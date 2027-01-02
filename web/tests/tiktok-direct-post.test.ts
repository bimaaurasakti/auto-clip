import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { getWebEnv } from "@/lib/env";
import {
  signTikTokMediaUrl,
  verifyTikTokMediaSignature,
} from "@/lib/tiktok-media-signature";
import {
  fetchTikTokPublishStatus,
  initTikTokDirectPost,
  queryTikTokCreatorInfo,
  refreshTikTokAccessToken,
  validateTikTokDirectPostInput,
} from "@/lib/tiktok";
import { createTikTokDirectPostHandlers } from "@/lib/handlers/tiktok-direct-post";
import type { WebRepository } from "@/lib/supabase";
import type { ClipItem, TikTokCreatorInfo } from "@/lib/types";

const TEST_SECRET = "0123456789abcdef0123456789abcdef";

function makeCreatorInfo(
  overrides: Partial<TikTokCreatorInfo> = {},
): TikTokCreatorInfo {
  return {
    creator_avatar_url: "https://cdn.tiktok.example/avatar.jpg",
    creator_username: "bima_creator",
    creator_nickname: "Bima Studio",
    privacy_level_options: [
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "SELF_ONLY",
    ],
    comment_disabled: false,
    duet_disabled: false,
    stitch_disabled: true,
    max_video_post_duration_sec: 180,
    can_post: true,
    cannot_post_reason: null,
    ...overrides,
  };
}

function makeClip(overrides: Partial<ClipItem> = {}): ClipItem {
  return {
    id: "clip-tt-1",
    queue_id: "vq-1",
    start_time: 10,
    end_time: 42,
    r2_object_key: "clips/clip-tt-1.mp4",
    clean_r2_object_key: null,
    video_url: "https://pub-demo.r2.dev/clips/clip-tt-1.mp4",
    subtitle_segments: [],
    hook_text: "Hook TikTok",
    yt_title: "YT Title",
    yt_description: "YT Desc",
    tiktok_caption: "Initial TikTok caption #fyp",
    ig_caption: "IG Caption",
    validation_status: "PENDING_REVIEW",
    target_platforms: ["youtube", "tiktok"],
    publish_results: {},
    scheduled_at: null,
    validated_at: null,
    views_count: 0,
    likes_count: 0,
    comments_count: 0,
    last_synced_at: null,
    created_at: "2027-01-02T00:00:00.000Z",
    video_queue: null,
    ...overrides,
  };
}

describe("lib/tiktok-media-signature (PULL_FROM_URL HMAC proxy)", () => {
  it("signs and verifies a valid media URL within TTL", async () => {
    const nowSec = 1_800_000_000;
    const signed = await signTikTokMediaUrl({
      baseUrl: "https://auto-clip-lake.vercel.app/",
      clipId: "clip-abc-123",
      secret: TEST_SECRET,
      ttlSec: 1800,
      nowSec,
    });

    const parsed = new URL(signed);
    expect(parsed.origin).toBe("https://auto-clip-lake.vercel.app");
    expect(parsed.pathname).toBe("/api/tiktok/media/clip-abc-123");
    const exp = parsed.searchParams.get("exp");
    const sig = parsed.searchParams.get("sig");
    expect(exp).toBe(String(nowSec + 1800));
    expect(sig).toBeTruthy();

    await expect(
      verifyTikTokMediaSignature({
        clipId: "clip-abc-123",
        exp,
        sig,
        secret: TEST_SECRET,
        nowSec: nowSec + 100,
      }),
    ).resolves.toBe(true);
  });

  it("rejects tampered clipId, expired timestamp, or wrong secret", async () => {
    const nowSec = 1_800_000_000;
    const signed = await signTikTokMediaUrl({
      baseUrl: "https://auto-clip-lake.vercel.app",
      clipId: "clip-abc-123",
      secret: TEST_SECRET,
      ttlSec: 600,
      nowSec,
    });
    const parsed = new URL(signed);
    const exp = parsed.searchParams.get("exp");
    const sig = parsed.searchParams.get("sig");

    await expect(
      verifyTikTokMediaSignature({
        clipId: "clip-other",
        exp,
        sig,
        secret: TEST_SECRET,
        nowSec: nowSec + 10,
      }),
    ).resolves.toBe(false);

    await expect(
      verifyTikTokMediaSignature({
        clipId: "clip-abc-123",
        exp,
        sig,
        secret: TEST_SECRET,
        nowSec: nowSec + 601,
      }),
    ).resolves.toBe(false);

    await expect(
      verifyTikTokMediaSignature({
        clipId: "clip-abc-123",
        exp,
        sig,
        secret: "wrong-secret",
        nowSec: nowSec + 10,
      }),
    ).resolves.toBe(false);
  });
});

describe("validateTikTokDirectPostInput (Points 1–4 rules)", () => {
  it("enforces Point 1b (posting cap), Point 1c (max duration), Point 2b (manual privacy), Point 3a (commercial checkbox), Point 3b (branded vs SELF_ONLY), and Point 4 (consent)", () => {
    const creator = makeCreatorInfo({ max_video_post_duration_sec: 60 });

    // Point 1b: creator cannot post
    expect(
      validateTikTokDirectPostInput(
        {
          title: "Hello",
          privacyLevel: "PUBLIC_TO_EVERYONE",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContentEnabled: false,
          brandOrganic: false,
          brandContent: false,
          consentAccepted: true,
        },
        makeCreatorInfo({
          can_post: false,
          cannot_post_reason: "Posting limit reached. Please try again later.",
        }),
        30,
      ).ok,
    ).toBe(false);

    // Point 1c: duration exceeds max_video_post_duration_sec
    const durRes = validateTikTokDirectPostInput(
      {
        title: "Too long",
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: false,
        allowDuet: false,
        allowStitch: false,
        commercialContentEnabled: false,
        brandOrganic: false,
        brandContent: false,
        consentAccepted: true,
      },
      creator,
      65,
    );
    expect(durRes.ok).toBe(false);
    if (!durRes.ok) expect(durRes.error).toMatch(/duration|60/i);

    // Point 2b: privacyLevel missing or not in privacy_level_options
    expect(
      validateTikTokDirectPostInput(
        {
          title: "Missing privacy",
          privacyLevel: "",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContentEnabled: false,
          brandOrganic: false,
          brandContent: false,
          consentAccepted: true,
        },
        creator,
        30,
      ).ok,
    ).toBe(false);

    expect(
      validateTikTokDirectPostInput(
        {
          title: "Invalid option",
          privacyLevel: "FOLLOWER_OF_CREATOR",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContentEnabled: false,
          brandOrganic: false,
          brandContent: false,
          consentAccepted: true,
        },
        creator,
        30,
      ).ok,
    ).toBe(false);

    // Point 3a: commercial toggle ON with neither checkbox selected
    const commEmpty = validateTikTokDirectPostInput(
      {
        title: "Promo",
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: false,
        allowDuet: false,
        allowStitch: false,
        commercialContentEnabled: true,
        brandOrganic: false,
        brandContent: false,
        consentAccepted: true,
      },
      creator,
      30,
    );
    expect(commEmpty.ok).toBe(false);
    if (!commEmpty.ok) {
      expect(commEmpty.error).toContain(
        "You need to indicate if your content promotes yourself, a third party, or both.",
      );
    }

    // Point 3b: Branded Content cannot be SELF_ONLY
    const brandedPrivate = validateTikTokDirectPostInput(
      {
        title: "Sponsored",
        privacyLevel: "SELF_ONLY",
        allowComment: false,
        allowDuet: false,
        allowStitch: false,
        commercialContentEnabled: true,
        brandOrganic: false,
        brandContent: true,
        consentAccepted: true,
      },
      creator,
      30,
    );
    expect(brandedPrivate.ok).toBe(false);
    if (!brandedPrivate.ok) {
      expect(brandedPrivate.error).toContain(
        "Branded content visibility cannot be set to private.",
      );
    }

    // Point 4: consent must be accepted
    expect(
      validateTikTokDirectPostInput(
        {
          title: "No consent",
          privacyLevel: "PUBLIC_TO_EVERYONE",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContentEnabled: false,
          brandOrganic: false,
          brandContent: false,
          consentAccepted: false,
        },
        creator,
        30,
      ).ok,
    ).toBe(false);

    // Valid input: verify API polarity inversion & disabled creator interactions forced to disabled
    const valid = validateTikTokDirectPostInput(
      {
        title: "Valid post #fyp",
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: false,
        allowStitch: true, // creator.stitch_disabled is true, so must stay disabled
        commercialContentEnabled: true,
        brandOrganic: true,
        brandContent: true,
        consentAccepted: true,
      },
      creator,
      32,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.settings.privacy_level).toBe("PUBLIC_TO_EVERYONE");
      expect(valid.settings.disable_comment).toBe(false);
      expect(valid.settings.disable_duet).toBe(true);
      expect(valid.settings.disable_stitch).toBe(true);
      expect(valid.settings.brand_organic_toggle).toBe(true);
      expect(valid.settings.brand_content_toggle).toBe(true);
      expect(valid.settings.consent_policy_version).toBe("branded_and_music");
    }
  });
});

describe("TikTok Open API v2 client helpers", () => {
  it("queries creator_info and maps posting cap errors to can_post=false", async () => {
    const okFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            creator_avatar_url: "https://cdn.tiktok.example/a.jpg",
            creator_username: "bima",
            creator_nickname: "Bima",
            privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
            comment_disabled: false,
            duet_disabled: true,
            stitch_disabled: false,
            max_video_post_duration_sec: 600,
          },
          error: { code: "ok", message: "" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const info = await queryTikTokCreatorInfo("act_ok", okFetch);
    expect(info.creator_nickname).toBe("Bima");
    expect(info.can_post).toBe(true);
    expect(info.duet_disabled).toBe(true);
    expect(info.max_video_post_duration_sec).toBe(600);

    const cappedFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {},
          error: {
            code: "spam_risk_too_many_posts",
            message: "Daily post limit reached",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const capped = await queryTikTokCreatorInfo("act_ok", cappedFetch);
    expect(capped.can_post).toBe(false);
    expect(capped.cannot_post_reason).toMatch(/try again later|limit/i);
  });

  it("refreshes access token, initializes direct post, and fetches publish status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "act_new",
            refresh_token: "rft_rotated",
            open_id: "oid_1",
            scope: "user.info.basic,video.publish",
            expires_in: 86400,
            refresh_expires_in: 31536000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { publish_id: "v_pub_999" },
            error: { code: "ok", message: "" },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              status: "PUBLISH_COMPLETE",
              publicaly_available_post_id: ["74999111"],
            },
            error: { code: "ok", message: "" },
          }),
          { status: 200 },
        ),
      );

    const refreshed = await refreshTikTokAccessToken(
      {
        clientKey: "ck",
        clientSecret: "cs",
        refreshToken: "rft_old",
      },
      fetchMock,
    );
    expect(refreshed.access_token).toBe("act_new");
    expect(refreshed.refresh_token).toBe("rft_rotated");

    const init = await initTikTokDirectPost(
      {
        accessToken: "act_new",
        postInfo: {
          title: "Clip title",
          privacy_level: "PUBLIC_TO_EVERYONE",
          disable_comment: false,
          disable_duet: true,
          disable_stitch: true,
          brand_organic_toggle: true,
          brand_content_toggle: false,
        },
        sourceInfo: {
          source: "PULL_FROM_URL",
          video_url: "https://auto-clip-lake.vercel.app/api/tiktok/media/clip-1?exp=1&sig=abc",
        },
      },
      fetchMock,
    );
    expect(init.publish_id).toBe("v_pub_999");

    const status = await fetchTikTokPublishStatus("act_new", "v_pub_999", fetchMock);
    expect(status.status).toBe("PUBLISH_COMPLETE");
    expect(status.publicPostIds).toEqual(["74999111"]);
  });
});

describe("TikTok Direct Post HTTP handlers", () => {
  const configuredEnv = getWebEnv({
    NODE_ENV: "production",
    SESSION_SECRET: TEST_SECRET,
    TIKTOK_CLIENT_KEY: "ck_live",
    TIKTOK_CLIENT_SECRET: "cs_live",
    TIKTOK_REDIRECT_URI: "https://auto-clip-lake.vercel.app/tiktok/callback",
    R2_ACCOUNT_ID: "acc",
    R2_ACCESS_KEY_ID: "ak",
    R2_SECRET_ACCESS_KEY: "sk",
    R2_BUCKET_NAME: "bucket",
    R2_PUBLIC_URL: "https://pub-demo.r2.dev",
  } as unknown as NodeJS.ProcessEnv);

  function createFakeRepo(initialClip: ClipItem): {
    repo: WebRepository;
    state: {
      clip: ClipItem;
      savedTokens: Array<Record<string, unknown>>;
    };
  } {
    const state = {
      clip: { ...initialClip },
      savedTokens: [] as Array<Record<string, unknown>>,
    };
    const repo = {
      async getClip(id: string) {
        return id === state.clip.id ? { ...state.clip } : null;
      },
      async updateClip(id: string, patch: Record<string, unknown>) {
        if (id !== state.clip.id) throw new Error("Not found");
        state.clip = { ...state.clip, ...patch } as ClipItem;
        return { ...state.clip };
      },
      async getTikTokOAuthTokens() {
        return {
          refreshToken: "rft_db_1",
          accessToken: "act_cached_1",
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          openId: "oid_1",
          scope: "user.info.basic,video.upload,video.publish",
        };
      },
      async saveTikTokOAuthTokens(input: Record<string, unknown>) {
        state.savedTokens.push(input);
      },
    } as unknown as WebRepository;
    return { repo, state };
  }

  it("GET /api/tiktok/creator-info returns creator details", async () => {
    const { repo } = createFakeRepo(makeClip());
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            creator_avatar_url: "https://cdn.tiktok.example/av.jpg",
            creator_username: "bima_dev",
            creator_nickname: "Bima Dev",
            privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
            comment_disabled: false,
            duet_disabled: false,
            stitch_disabled: true,
            max_video_post_duration_sec: 180,
          },
          error: { code: "ok", message: "" },
        }),
        { status: 200 },
      ),
    );
    const handlers = createTikTokDirectPostHandlers({
      env: configuredEnv,
      repo,
      fetchImpl: fetchMock,
    });
    const req = new NextRequest("https://auto-clip-lake.vercel.app/api/tiktok/creator-info");
    const res = await handlers.creatorInfo(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.connected).toBe(true);
    expect(json.creatorInfo.creator_nickname).toBe("Bima Dev");
    expect(json.creatorInfo.stitch_disabled).toBe(true);
  });

  it("POST /api/tiktok/direct-post initializes PULL_FROM_URL with signed media proxy, persists settings, and returns processing notice", async () => {
    const { repo, state } = createFakeRepo(makeClip());
    const initPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/creator_info/query/")) {
        return new Response(
          JSON.stringify({
            data: {
              creator_avatar_url: "https://cdn.tiktok.example/av.jpg",
              creator_username: "bima_dev",
              creator_nickname: "Bima Dev",
              privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
              comment_disabled: false,
              duet_disabled: true,
              stitch_disabled: false,
              max_video_post_duration_sec: 180,
            },
            error: { code: "ok", message: "" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/post/publish/video/init/")) {
        initPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            data: { publish_id: "v_direct_123" },
            error: { code: "ok", message: "" },
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const handlers = createTikTokDirectPostHandlers({
      env: configuredEnv,
      repo,
      fetchImpl: fetchMock,
    });

    const req = new NextRequest("https://auto-clip-lake.vercel.app/api/tiktok/direct-post", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clipId: "clip-tt-1",
        title: "My direct clip #fyp",
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: true, // creator duet_disabled=true => must send disable_duet=true
        allowStitch: false,
        commercialContentEnabled: true,
        brandOrganic: true,
        brandContent: false,
        consentAccepted: true,
      }),
    });

    const res = await handlers.directPost(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.publishId).toBe("v_direct_123");
    expect(data.processingNotice).toMatch(/few minutes/i);

    expect(initPayloads).toHaveLength(1);
    const postInfo = initPayloads[0].post_info as Record<string, unknown>;
    expect(postInfo.title).toBe("My direct clip #fyp");
    expect(postInfo.privacy_level).toBe("PUBLIC_TO_EVERYONE");
    expect(postInfo.disable_comment).toBe(false);
    expect(postInfo.disable_duet).toBe(true);
    expect(postInfo.disable_stitch).toBe(true);
    expect(postInfo.brand_organic_toggle).toBe(true);
    expect(postInfo.brand_content_toggle).toBe(false);

    const sourceInfo = initPayloads[0].source_info as Record<string, unknown>;
    expect(sourceInfo.source).toBe("PULL_FROM_URL");
    expect(String(sourceInfo.video_url)).toMatch(
      /^https:\/\/auto-clip-lake\.vercel\.app\/api\/tiktok\/media\/clip-tt-1\?exp=\d+&sig=/,
    );

    expect(state.clip.tiktok_caption).toBe("My direct clip #fyp");
    expect(state.clip.tiktok_post_settings?.privacy_level).toBe("PUBLIC_TO_EVERYONE");
    expect((state.clip.publish_results.tiktok as Record<string, unknown>).status).toBe("PROCESSING");
  });

  it("POST /api/tiktok/publish-status syncs PUBLISH_COMPLETE and keeps validation_status when other platforms remain pending", async () => {
    const { repo, state } = createFakeRepo(
      makeClip({
        target_platforms: ["youtube", "tiktok"],
        publish_results: {
          tiktok: {
            status: "PROCESSING",
            external_id: "v_direct_123",
            url: null,
            error: null,
            updated_at: "2027-01-02T00:00:00.000Z",
          },
        },
      }),
    );

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            status: "PUBLISH_COMPLETE",
            publicaly_available_post_id: ["74999222"],
          },
          error: { code: "ok", message: "" },
        }),
        { status: 200 },
      ),
    );

    const handlers = createTikTokDirectPostHandlers({
      env: configuredEnv,
      repo,
      fetchImpl: fetchMock,
    });

    const req = new NextRequest("https://auto-clip-lake.vercel.app/api/tiktok/publish-status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clipId: "clip-tt-1", publishId: "v_direct_123" }),
    });

    const res = await handlers.publishStatus(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe("PUBLISH_COMPLETE");
    expect((state.clip.publish_results.tiktok as Record<string, unknown>).status).toBe("PUBLISHED");
    // YouTube is still pending, so clip must remain PENDING_REVIEW (not prematurely PUBLISHED)
    expect(state.clip.validation_status).toBe("PENDING_REVIEW");
  });

  it("GET /api/tiktok/media/[id] rejects invalid signature with 403 and streams MP4 with valid signature", async () => {
    const { repo } = createFakeRepo(makeClip());
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const handlers = createTikTokDirectPostHandlers({
      env: configuredEnv,
      repo,
      getR2ObjectStreamFn: vi.fn().mockResolvedValue({
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(mp4Bytes);
            controller.close();
          },
        }),
        contentType: "video/mp4",
        contentLength: mp4Bytes.byteLength,
        contentRange: null,
        status: 200,
      }),
    });

    const badReq = new NextRequest(
      "https://auto-clip-lake.vercel.app/api/tiktok/media/clip-tt-1?exp=9999999999&sig=invalid",
    );
    const badRes = await handlers.mediaProxy(badReq, {
      params: Promise.resolve({ id: "clip-tt-1" }),
    });
    expect(badRes.status).toBe(403);

    const signedUrl = await signTikTokMediaUrl({
      baseUrl: "https://auto-clip-lake.vercel.app",
      clipId: "clip-tt-1",
      secret: TEST_SECRET,
      ttlSec: 1800,
    });
    const okReq = new NextRequest(signedUrl);
    const okRes = await handlers.mediaProxy(okReq, {
      params: Promise.resolve({ id: "clip-tt-1" }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("video/mp4");
    expect(okRes.headers.get("accept-ranges")).toBe("bytes");
    const received = new Uint8Array(await okRes.arrayBuffer());
    expect(Array.from(received)).toEqual(Array.from(mp4Bytes));
  });
});
