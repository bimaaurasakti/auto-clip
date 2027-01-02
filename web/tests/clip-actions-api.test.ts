import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getWebEnv } from "@/lib/env";
import { GithubTriggerApiError } from "@/lib/github";
import { SupabaseWebRepository } from "@/lib/supabase";
import { createClipActionHandlers } from "@/lib/handlers/clip-actions";
import type { ClipItem, ClipValidationStatus } from "@/lib/types";

type RawClipRow = Omit<ClipItem, "video_queue"> & {
  video_queue?: {
    title: string | null;
    youtube_url: string;
    youtube_video_id: string;
  } | null;
};

function createFakeClipsClient(initialClips: RawClipRow[]) {
  const rows = initialClips.map((c) => ({ ...c }));

  class FakeClipsQuery implements PromiseLike<{ data: unknown; error: unknown }> {
    private filters: Array<(row: RawClipRow) => boolean> = [];
    private pendingPatch: Record<string, unknown> | null = null;

    select() {
      return this;
    }

    eq(column: string, value: unknown) {
      const key = column as keyof RawClipRow;
      this.filters.push((row) => row[key] === value);
      return this;
    }

    in(column: string, values: unknown[]) {
      const key = column as keyof RawClipRow;
      const allowed = new Set(values);
      this.filters.push((row) => allowed.has(row[key]));
      return this;
    }

    order() {
      return this;
    }

    limit() {
      return this;
    }

    update(patch: Record<string, unknown>) {
      this.pendingPatch = patch;
      return this;
    }

    private execute(): { data: unknown; error: unknown } {
      if (this.pendingPatch) {
        const updated: RawClipRow[] = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (this.filters.every((fn) => fn(rows[i]))) {
            rows[i] = { ...rows[i], ...this.pendingPatch };
            updated.push({ ...rows[i] });
          }
        }
        return { data: updated, error: null };
      }

      const matched = rows
        .filter((row) => this.filters.every((fn) => fn(row)))
        .map((row) => ({ ...row }));
      return { data: matched, error: null };
    }

    then<TResult1 = { data: unknown; error: unknown }, TResult2 = never>(
      onfulfilled?:
        | ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>)
        | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  const client = {
    from(table: string) {
      if (table !== "clips") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return new FakeClipsQuery();
    },
  } as unknown as SupabaseClient;

  return { client, rows };
}

function makeClipRow(
  overrides: Partial<RawClipRow> & {
    id: string;
    validation_status: ClipValidationStatus;
  },
): RawClipRow {
  return {
    id: overrides.id,
    queue_id: overrides.queue_id ?? "vq-1",
    start_time: overrides.start_time ?? 12,
    end_time: overrides.end_time ?? 44,
    r2_object_key: overrides.r2_object_key ?? `clips/${overrides.id}.mp4`,
    clean_r2_object_key: overrides.clean_r2_object_key ?? null,
    video_url: overrides.video_url ?? `https://cdn.example.com/clips/${overrides.id}.mp4`,
    subtitle_segments: overrides.subtitle_segments ?? [],
    hook_text: overrides.hook_text ?? "Hook pembuka",
    yt_title: overrides.yt_title ?? "Judul Awal #Shorts",
    yt_description: overrides.yt_description ?? "Deskripsi awal",
    tiktok_caption: overrides.tiktok_caption ?? "Caption TikTok awal",
    ig_caption: overrides.ig_caption ?? "Caption IG awal",
    validation_status: overrides.validation_status,
    target_platforms: overrides.target_platforms ?? ["youtube", "tiktok", "instagram"],
    publish_results: overrides.publish_results ?? {},
    scheduled_at: overrides.scheduled_at ?? null,
    validated_at: overrides.validated_at ?? null,
    views_count: 0,
    likes_count: 0,
    comments_count: 0,
    last_synced_at: null,
    created_at: overrides.created_at ?? "2026-12-11T08:00:00.000Z",
    video_queue: {
      title: "Episode 10",
      youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      youtube_video_id: "dQw4w9WgXcQ",
    },
  };
}

const fullEnv = getWebEnv({
  NODE_ENV: "test",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "srv-role-key",
  GITHUB_PAT: "ghp_secret",
  GITHUB_OWNER: "bima-dev",
  GITHUB_REPO: "AutoClip",
  GITHUB_WORKFLOW_REF: "main",
  R2_ACCOUNT_ID: "acc123",
  R2_ACCESS_KEY_ID: "key123",
  R2_SECRET_ACCESS_KEY: "sec123",
  R2_BUCKET_NAME: "autoclip-bucket",
} as unknown as NodeJS.ProcessEnv);

describe("Clip Validation Actions API (/api/clips/[id]/approve & /api/clips/[id]/reject)", () => {
  it("POST /api/clips/[id]/approve updates edited copywriting, targetPlatforms, sets PUBLISHING, and triggers publish_clip.yml", async () => {
    const { client, rows } = createFakeClipsClient([
      makeClipRow({ id: "clip-1", validation_status: "PENDING_REVIEW" }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerPublishMock = vi.fn().mockResolvedValue({
      ok: true,
      message: "Workflow publish_clip.yml berhasil dipicu.",
      ref: "main",
      clipId: "clip-1",
    });

    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: triggerPublishMock,
    });

    const req = new NextRequest("http://localhost:3000/api/clips/clip-1/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ytTitle: "  Judul Baru Lebih Tajam #Shorts  ",
        ytDescription: "Deskripsi baru",
        tiktokCaption: "TikTok baru #fyp",
        igCaption: "IG Reels baru",
        targetPlatforms: ["youtube", "instagram"],
      }),
    });

    const res = await handlers.approve(req, {
      params: Promise.resolve({ id: "clip-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.item.validation_status).toBe("PUBLISHING");
    expect(body.item.yt_title).toBe("Judul Baru Lebih Tajam #Shorts");
    expect(body.item.yt_description).toBe("Deskripsi baru");
    expect(body.item.tiktok_caption).toBe("TikTok baru #fyp");
    expect(body.item.ig_caption).toBe("IG Reels baru");
    expect(body.item.target_platforms).toEqual(["youtube", "instagram"]);
    expect(body.item.validated_at).toBeTruthy();

    expect(triggerPublishMock).toHaveBeenCalledTimes(1);
    expect(triggerPublishMock).toHaveBeenCalledWith(
      expect.objectContaining({ clipId: "clip-1" }),
    );
    expect(rows[0].validation_status).toBe("PUBLISHING");
  });

  it("POST /api/clips/[id]/approve allows PARTIAL_FAILED retry and preserves already-PUBLISHED platforms in target_platforms", async () => {
    const { client } = createFakeClipsClient([
      makeClipRow({
        id: "clip-partial",
        validation_status: "PARTIAL_FAILED",
        target_platforms: ["youtube", "tiktok"],
        publish_results: {
          youtube: {
            status: "PUBLISHED",
            external_id: "yt-99",
            url: "https://youtube.com/shorts/yt-99",
            error: null,
            updated_at: "2026-12-11T09:00:00.000Z",
          },
          tiktok: {
            status: "FAILED",
            external_id: null,
            url: null,
            error: "Token expired",
            updated_at: "2026-12-11T09:00:00.000Z",
          },
        },
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerPublishMock = vi.fn().mockResolvedValue({
      ok: true,
      message: "Dispatched",
      ref: "main",
      clipId: "clip-partial",
    });

    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: triggerPublishMock,
    });

    // Even if client sends only ["tiktok"], already-PUBLISHED "youtube" is preserved
    const req = new NextRequest("http://localhost:3000/api/clips/clip-partial/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetPlatforms: ["tiktok"],
      }),
    });

    const res = await handlers.approve(req, {
      params: Promise.resolve({ id: "clip-partial" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.item.validation_status).toBe("PUBLISHING");
    expect(body.item.target_platforms).toEqual(["youtube", "tiktok"]);
    expect(triggerPublishMock).toHaveBeenCalledTimes(1);
  });

  it("POST /api/clips/[id]/approve returns 400 on ytTitle > 100 chars, empty/invalid targetPlatforms, or invalid JSON without calling GitHub", async () => {
    const { client } = createFakeClipsClient([
      makeClipRow({ id: "clip-1", validation_status: "PENDING_REVIEW" }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerPublishMock = vi.fn();
    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: triggerPublishMock,
    });

    // 1. ytTitle > 100 chars
    const longTitleRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-1/approve", {
        method: "POST",
        body: JSON.stringify({ ytTitle: "A".repeat(101) }),
      }),
      { params: Promise.resolve({ id: "clip-1" }) },
    );
    expect(longTitleRes.status).toBe(400);

    // 2. Empty targetPlatforms
    const emptyPlatRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-1/approve", {
        method: "POST",
        body: JSON.stringify({ targetPlatforms: [] }),
      }),
      { params: Promise.resolve({ id: "clip-1" }) },
    );
    expect(emptyPlatRes.status).toBe(400);

    // 3. Unknown target platform
    const badPlatRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-1/approve", {
        method: "POST",
        body: JSON.stringify({ targetPlatforms: ["facebook"] }),
      }),
      { params: Promise.resolve({ id: "clip-1" }) },
    );
    expect(badPlatRes.status).toBe(400);

    // 4. Malformed JSON
    const badJsonRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-1/approve", {
        method: "POST",
        body: "{bad",
      }),
      { params: Promise.resolve({ id: "clip-1" }) },
    );
    expect(badJsonRes.status).toBe(400);

    expect(triggerPublishMock).not.toHaveBeenCalled();
  });

  it("POST /api/clips/[id]/approve returns 404 when missing, 409 on non-approvable status, 503 when GitHub unconfigured, and rolls back status on 502 GitHub failure", async () => {
    const { client, rows } = createFakeClipsClient([
      makeClipRow({ id: "clip-pub", validation_status: "PUBLISHING" }),
      makeClipRow({ id: "clip-review", validation_status: "PENDING_REVIEW" }),
    ]);
    const repo = new SupabaseWebRepository(client);

    // 404
    const handlersOk = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: vi.fn(),
    });
    const res404 = await handlersOk.approve(
      new NextRequest("http://localhost:3000/api/clips/missing/approve", { method: "POST" }),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(res404.status).toBe(404);

    // 409 on PUBLISHING
    const res409 = await handlersOk.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-pub/approve", { method: "POST" }),
      { params: Promise.resolve({ id: "clip-pub" }) },
    );
    expect(res409.status).toBe(409);

    // 503 when GitHub env missing -> does NOT mutate status to PUBLISHING
    const noGithubEnv = getWebEnv({
      NODE_ENV: "test",
      NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "srv-role-key",
    } as unknown as NodeJS.ProcessEnv);
    const handlersNoGh = createClipActionHandlers({ repo, env: noGithubEnv });
    const res503 = await handlersNoGh.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-review/approve", { method: "POST" }),
      { params: Promise.resolve({ id: "clip-review" }) },
    );
    expect(res503.status).toBe(503);
    expect(rows[1].validation_status).toBe("PENDING_REVIEW");

    // 502 GitHub dispatch failure -> rolls back status to PENDING_REVIEW while preserving edited copywriting
    const failingTrigger = vi
      .fn()
      .mockRejectedValue(new GithubTriggerApiError("GitHub 500", 500));
    const handlersFail = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: failingTrigger,
    });
    const res502 = await handlersFail.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-review/approve", {
        method: "POST",
        body: JSON.stringify({ ytTitle: "Judul Tersimpan Walau Gagal Trigger" }),
      }),
      { params: Promise.resolve({ id: "clip-review" }) },
    );
    expect(res502.status).toBe(502);
    expect(rows[1].validation_status).toBe("PENDING_REVIEW");
    expect(rows[1].yt_title).toBe("Judul Tersimpan Walau Gagal Trigger");
  });

  it("POST /api/clips/[id]/reject deletes R2 object first and marks clip REJECTED, or fails safely with 404 / 409 / 503 / 502 without orphaning R2 files", async () => {
    const { client, rows } = createFakeClipsClient([
      makeClipRow({
        id: "clip-reject-me",
        validation_status: "PENDING_REVIEW",
        r2_object_key: "clips/vq-1/clip-reject-me.mp4",
      }),
      makeClipRow({
        id: "clip-already-pub",
        validation_status: "PUBLISHED",
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const deleteR2Mock = vi.fn().mockResolvedValue(undefined);

    // 1. 409 on PUBLISHED without calling deleteR2Object
    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      deleteR2ObjectFn: deleteR2Mock,
    });
    const res409 = await handlers.reject(
      new NextRequest("http://localhost:3000/api/clips/clip-already-pub/reject", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "clip-already-pub" }) },
    );
    expect(res409.status).toBe(409);
    expect(deleteR2Mock).not.toHaveBeenCalled();

    // 2. 503 when R2 env is missing -> does NOT mark REJECTED
    const noR2Env = getWebEnv({
      NODE_ENV: "test",
      NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "srv-role-key",
    } as unknown as NodeJS.ProcessEnv);
    const handlersNoR2 = createClipActionHandlers({
      repo,
      env: noR2Env,
      deleteR2ObjectFn: deleteR2Mock,
    });
    const res503 = await handlersNoR2.reject(
      new NextRequest("http://localhost:3000/api/clips/clip-reject-me/reject", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "clip-reject-me" }) },
    );
    expect(res503.status).toBe(503);
    expect(rows[0].validation_status).toBe("PENDING_REVIEW");

    // 3. 502 when R2 delete throws -> does NOT mark REJECTED
    const failingR2 = vi.fn().mockRejectedValue(new Error("S3 timeout"));
    const handlersFailR2 = createClipActionHandlers({
      repo,
      env: fullEnv,
      deleteR2ObjectFn: failingR2,
    });
    const res502 = await handlersFailR2.reject(
      new NextRequest("http://localhost:3000/api/clips/clip-reject-me/reject", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "clip-reject-me" }) },
    );
    expect(res502.status).toBe(502);
    expect(rows[0].validation_status).toBe("PENDING_REVIEW");

    // 4. 200 success -> deletes R2 object and updates validation_status = REJECTED
    const res200 = await handlers.reject(
      new NextRequest("http://localhost:3000/api/clips/clip-reject-me/reject", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "clip-reject-me" }) },
    );
    expect(res200.status).toBe(200);
    const body200 = await res200.json();
    expect(body200.ok).toBe(true);
    expect(body200.item.validation_status).toBe("REJECTED");
    expect(body200.item.validated_at).toBeTruthy();
    expect(deleteR2Mock).toHaveBeenCalledWith(
      "clips/vq-1/clip-reject-me.mp4",
      expect.objectContaining({ env: fullEnv }),
    );
    expect(rows[0].validation_status).toBe("REJECTED");
  });

  it("POST /api/clips/[id]/retrim updates timestamps, triggers rerender_clip.yml, and rolls back on GitHub error", async () => {
    const { client, rows } = createFakeClipsClient([
      makeClipRow({
        id: "clip-retrim-1",
        start_time: 15,
        end_time: 45,
        validation_status: "PENDING_REVIEW",
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerRerenderMock = vi.fn().mockResolvedValue({
      ok: true,
      message: "Dispatched rerender_clip.yml",
      ref: "main",
      clipId: "clip-retrim-1",
    });

    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerRerenderWorkflow: triggerRerenderMock,
    });

    // 1. Invalid duration (< 5s) -> 400
    const badRes = await handlers.retrim(
      new NextRequest("http://localhost:3000/api/clips/clip-retrim-1/retrim", {
        method: "POST",
        body: JSON.stringify({ startTime: 20, endTime: 23 }),
      }),
      { params: Promise.resolve({ id: "clip-retrim-1" }) },
    );
    expect(badRes.status).toBe(400);
    expect(triggerRerenderMock).not.toHaveBeenCalled();

    // 2. Valid payload -> updates start_time & end_time and triggers workflow
    const okRes = await handlers.retrim(
      new NextRequest("http://localhost:3000/api/clips/clip-retrim-1/retrim", {
        method: "POST",
        body: JSON.stringify({ startTime: 18.5, endTime: 50.5 }),
      }),
      { params: Promise.resolve({ id: "clip-retrim-1" }) },
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.item.start_time).toBe(18.5);
    expect(okBody.item.end_time).toBe(50.5);
    expect(triggerRerenderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clipId: "clip-retrim-1",
        mode: "full",
        prevStartTime: 15,
      }),
    );

    // 3. GitHub failure -> 502 and rolls back timestamps
    const failingHandlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerRerenderWorkflow: vi
        .fn()
        .mockRejectedValue(new GithubTriggerApiError("Rate limited", 429)),
    });
    const failRes = await failingHandlers.retrim(
      new NextRequest("http://localhost:3000/api/clips/clip-retrim-1/retrim", {
        method: "POST",
        body: JSON.stringify({ startTime: 22, endTime: 55 }),
      }),
      { params: Promise.resolve({ id: "clip-retrim-1" }) },
    );
    expect(failRes.status).toBe(502);
    expect(rows[0].start_time).toBe(18.5);
    expect(rows[0].end_time).toBe(50.5);
  });

  it("POST /api/clips/[id]/approve supports Smart Scheduler validation, immediate YouTube publishAt dispatch, and deferred TikTok/IG scheduling", async () => {
    const fixedNow = () => new Date("2026-12-11T08:00:00.000Z");
    const { client, rows } = createFakeClipsClient([
      makeClipRow({ id: "clip-sched-yt", validation_status: "PENDING_REVIEW" }),
      makeClipRow({
        id: "clip-sched-social",
        validation_status: "PENDING_REVIEW",
        target_platforms: ["tiktok", "instagram"],
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerPublishMock = vi.fn().mockResolvedValue({
      ok: true,
      message: "Dispatched",
      ref: "main",
      clipId: "clip-sched-yt",
    });

    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: triggerPublishMock,
      now: fixedNow,
    });

    // 1. Past scheduledAt -> 400
    const pastRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-sched-yt/approve", {
        method: "POST",
        body: JSON.stringify({ scheduledAt: "2026-12-11T07:55:00.000Z" }),
      }),
      { params: Promise.resolve({ id: "clip-sched-yt" }) },
    );
    expect(pastRes.status).toBe(400);
    expect(triggerPublishMock).not.toHaveBeenCalled();

    // 2. Future schedule including YouTube -> persists scheduled_at and dispatches publish_clip.yml
    const ytRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-sched-yt/approve", {
        method: "POST",
        body: JSON.stringify({
          targetPlatforms: ["youtube", "tiktok"],
          scheduledAt: "2026-12-11T11:00:00.000Z",
        }),
      }),
      { params: Promise.resolve({ id: "clip-sched-yt" }) },
    );
    expect(ytRes.status).toBe(200);
    const ytBody = await ytRes.json();
    expect(ytBody.item.scheduled_at).toBe("2026-12-11T11:00:00.000Z");
    expect(triggerPublishMock).toHaveBeenCalledTimes(1);

    // 3. Future schedule for TikTok/Instagram only -> stores SCHEDULED without immediate GitHub dispatch
    const socialRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-sched-social/approve", {
        method: "POST",
        body: JSON.stringify({
          targetPlatforms: ["tiktok", "instagram"],
          scheduledAt: "2026-12-11T13:00:00.000Z",
        }),
      }),
      { params: Promise.resolve({ id: "clip-sched-social" }) },
    );
    expect(socialRes.status).toBe(200);
    const socialBody = await socialRes.json();
    expect(socialBody.item.validation_status).toBe("PUBLISHING");
    expect(socialBody.item.scheduled_at).toBe("2026-12-11T13:00:00.000Z");
    expect(rows[1].publish_results).toMatchObject({
      tiktok: { status: "SCHEDULED", scheduled_for: "2026-12-11T13:00:00.000Z" },
      instagram: { status: "SCHEDULED", scheduled_for: "2026-12-11T13:00:00.000Z" },
    });
    expect(triggerPublishMock).toHaveBeenCalledTimes(1);
  });

  it("POST /api/clips/[id]/subtitle validates segments, updates DB, dispatches subtitle_only workflow, and rolls back on GitHub error", async () => {
    const initialSegments = [
      {
        start: 0.1,
        end: 1.0,
        words: [{ word: "Awal", start: 0.1, end: 1.0 }],
      },
    ];
    const { client, rows } = createFakeClipsClient([
      makeClipRow({
        id: "clip-sub-1",
        validation_status: "PENDING_REVIEW",
        subtitle_segments: initialSegments,
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerRerenderMock = vi.fn().mockResolvedValue({
      ok: true,
      message: "Dispatched",
      ref: "main",
      clipId: "clip-sub-1",
    });

    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerRerenderWorkflow: triggerRerenderMock,
    });

    const badRes = await handlers.subtitle(
      new NextRequest("http://localhost:3000/api/clips/clip-sub-1/subtitle", {
        method: "POST",
        body: JSON.stringify({ subtitleSegments: [] }),
      }),
      { params: Promise.resolve({ id: "clip-sub-1" }) },
    );
    expect(badRes.status).toBe(400);
    expect(triggerRerenderMock).not.toHaveBeenCalled();

    const editedSegments = [
      {
        start: 0.1,
        end: 1.0,
        words: [{ word: "Perbaikan", start: 0.1, end: 1.0 }],
      },
    ];
    const okRes = await handlers.subtitle(
      new NextRequest("http://localhost:3000/api/clips/clip-sub-1/subtitle", {
        method: "POST",
        body: JSON.stringify({ subtitleSegments: editedSegments }),
      }),
      { params: Promise.resolve({ id: "clip-sub-1" }) },
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.item.subtitle_segments).toEqual(editedSegments);
    expect(triggerRerenderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clipId: "clip-sub-1",
        mode: "subtitle_only",
      }),
    );

    const failingHandlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerRerenderWorkflow: vi
        .fn()
        .mockRejectedValue(new GithubTriggerApiError("Rate limited", 429)),
    });
    const failRes = await failingHandlers.subtitle(
      new NextRequest("http://localhost:3000/api/clips/clip-sub-1/subtitle", {
        method: "POST",
        body: JSON.stringify({
          subtitleSegments: [
            {
              start: 0.1,
              end: 1.0,
              words: [{ word: "Gagal", start: 0.1, end: 1.0 }],
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: "clip-sub-1" }) },
    );
    expect(failRes.status).toBe(502);
    expect(rows[0].subtitle_segments).toEqual(editedSegments);
  });

  it("POST /api/clips/[id]/reject also deletes clean_r2_object_key when present", async () => {
    const { client } = createFakeClipsClient([
      makeClipRow({
        id: "clip-rej-clean",
        validation_status: "PENDING_REVIEW",
        r2_object_key: "clips/vid/clip_1.mp4",
        clean_r2_object_key: "clips/vid/clip_1_clean.mp4",
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const deleteR2Mock = vi.fn().mockResolvedValue(undefined);
    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      deleteR2ObjectFn: deleteR2Mock,
    });

    const res = await handlers.reject(
      new NextRequest("http://localhost:3000/api/clips/clip-rej-clean/reject", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "clip-rej-clean" }) },
    );
    expect(res.status).toBe(200);
    expect(deleteR2Mock).toHaveBeenCalledWith("clips/vid/clip_1.mp4", { env: fullEnv });
    expect(deleteR2Mock).toHaveBeenCalledWith("clips/vid/clip_1_clean.mp4", { env: fullEnv });
  });

  it("POST /api/clips/[id]/approve validates and persists tiktokPostSettings and rejects branded+SELF_ONLY", async () => {
    const { client, rows } = createFakeClipsClient([
      makeClipRow({
        id: "clip-tt-approve-1",
        validation_status: "PENDING_REVIEW",
      }),
    ]);
    const repo = new SupabaseWebRepository(client);
    const triggerMock = vi.fn().mockResolvedValue({ message: "Triggered" });
    const handlers = createClipActionHandlers({
      repo,
      env: fullEnv,
      triggerPublishWorkflow: triggerMock,
    });

    // Rejects Branded Content + SELF_ONLY (Point 3b)
    const badRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-tt-approve-1/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetPlatforms: ["tiktok"],
          tiktokPostSettings: {
            privacy_level: "SELF_ONLY",
            disable_comment: true,
            disable_duet: true,
            disable_stitch: true,
            brand_organic_toggle: false,
            brand_content_toggle: true,
          },
        }),
      }),
      { params: Promise.resolve({ id: "clip-tt-approve-1" }) },
    );
    expect(badRes.status).toBe(400);

    // Accepts valid TikTok Direct Post settings
    const okRes = await handlers.approve(
      new NextRequest("http://localhost:3000/api/clips/clip-tt-approve-1/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetPlatforms: ["tiktok"],
          tiktokCaption: "Updated TikTok caption",
          tiktokPostSettings: {
            privacy_level: "PUBLIC_TO_EVERYONE",
            disable_comment: false,
            disable_duet: true,
            disable_stitch: true,
            brand_organic_toggle: true,
            brand_content_toggle: false,
            creator_nickname: "Bima Studio",
            consent_accepted_at: "2027-01-02T05:00:00.000Z",
          },
        }),
      }),
      { params: Promise.resolve({ id: "clip-tt-approve-1" }) },
    );
    expect(okRes.status).toBe(200);
    expect(rows[0].tiktok_post_settings?.privacy_level).toBe("PUBLIC_TO_EVERYONE");
    expect(rows[0].tiktok_post_settings?.brand_organic_toggle).toBe(true);
    expect(rows[0].tiktok_post_settings?.disable_comment).toBe(false);
    expect(rows[0].tiktok_post_settings?.consent_policy_version).toBe("music_only");
  });
});
