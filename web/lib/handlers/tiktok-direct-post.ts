import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import { getR2ObjectStream, type R2ObjectStreamResult } from "@/lib/r2";
import {
  createSupabaseWebRepository,
  type WebRepository,
} from "@/lib/supabase";
import {
  TIKTOK_PROCESSING_NOTICE,
  TikTokApiError,
  buildTikTokFileUploadSourceInfo,
  fetchTikTokPublishStatus,
  initTikTokDirectPost,
  queryTikTokCreatorInfo,
  refreshTikTokAccessToken,
  uploadTikTokVideoChunks,
  validateTikTokDirectPostInput,
  type TikTokDirectPostInput,
} from "@/lib/tiktok";
import {
  signTikTokMediaUrl,
  verifyTikTokMediaSignature,
} from "@/lib/tiktok-media-signature";
import {
  PUBLISH_PLATFORMS,
  type ClipItem,
  type PublishPlatform,
} from "@/lib/types";

export interface TikTokDirectPostHandlerDeps {
  env?: WebEnv;
  repo?: WebRepository;
  fetchImpl?: typeof fetch;
  getR2ObjectStreamFn?: typeof getR2ObjectStream;
  now?: () => Date;
}

export interface MediaRouteContext {
  params: Promise<{ id: string }>;
}

const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return true;
  }
}

function resolvePublicBaseUrl(req: NextRequest, cfg: WebEnv): string {
  if (cfg.appBaseUrl) {
    return cfg.appBaseUrl;
  }
  if (cfg.tiktokRedirectUri) {
    try {
      return new URL(cfg.tiktokRedirectUri).origin;
    } catch {
      // ignore invalid redirect URI
    }
  }
  return new URL(req.url).origin;
}

function resolveMediaSigningSecret(cfg: WebEnv): string | null {
  return cfg.sessionSecret || cfg.tiktokClientSecret || null;
}

function isPublishPlatform(value: string): value is PublishPlatform {
  return (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

function areAllTargetPlatformsDone(
  targetPlatforms: string[],
  publishResults: Record<string, unknown>,
): boolean {
  const validTargets = targetPlatforms
    .map((p) => p.trim().toLowerCase())
    .filter(isPublishPlatform);
  const targets = validTargets.length > 0 ? validTargets : ["tiktok"];
  return targets.every((platform) => {
    const entry = publishResults[platform];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }
    const status = String(
      (entry as { status?: unknown }).status ?? "",
    ).toUpperCase();
    return status === "PUBLISHED" || status === "SKIPPED";
  });
}

async function readStreamToUint8Array(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export function createTikTokDirectPostHandlers(
  deps?: TikTokDirectPostHandlerDeps,
) {
  function getEnv(): WebEnv {
    return deps?.env ?? getWebEnv();
  }

  function resolveRepo(envCfg: WebEnv): WebRepository | null {
    if (deps?.repo) {
      return deps.repo;
    }
    if (!envCfg.hasSupabase) {
      return null;
    }
    return createSupabaseWebRepository(envCfg);
  }

  function getFetch(): typeof fetch {
    return deps?.fetchImpl ?? fetch;
  }

  function getNow(): Date {
    return deps?.now ? deps.now() : new Date();
  }

  async function resolveAccessToken(
    envCfg: WebEnv,
    repo: WebRepository | null,
    forceRefresh = false,
  ): Promise<{ accessToken: string; refreshTokenUsed: string | null } | null> {
    const nowMs = getNow().getTime();
    let stored = null;
    if (repo && typeof repo.getTikTokOAuthTokens === "function") {
      try {
        stored = await repo.getTikTokOAuthTokens();
      } catch {
        stored = null;
      }
    }

    if (
      !forceRefresh &&
      stored?.accessToken &&
      stored.accessTokenExpiresAt
    ) {
      const expiresAtMs = Date.parse(stored.accessTokenExpiresAt);
      if (
        !Number.isNaN(expiresAtMs) &&
        expiresAtMs > nowMs + TOKEN_EXPIRY_BUFFER_MS
      ) {
        return {
          accessToken: stored.accessToken,
          refreshTokenUsed: stored.refreshToken,
        };
      }
    }

    const effectiveRefreshToken =
      stored?.refreshToken || envCfg.tiktokRefreshToken || null;

    if (
      effectiveRefreshToken &&
      envCfg.tiktokClientKey &&
      envCfg.tiktokClientSecret
    ) {
      const refreshed = await refreshTikTokAccessToken(
        {
          clientKey: envCfg.tiktokClientKey,
          clientSecret: envCfg.tiktokClientSecret,
          refreshToken: effectiveRefreshToken,
        },
        getFetch(),
      );
      const nextAccessToken = String(refreshed.access_token ?? "").trim();
      const nextRefreshToken =
        String(refreshed.refresh_token ?? "").trim() || effectiveRefreshToken;
      const expiresInSec =
        typeof refreshed.expires_in === "number" && refreshed.expires_in > 0
          ? refreshed.expires_in
          : 86400;
      const nextExpiresAt = new Date(
        nowMs + expiresInSec * 1000,
      ).toISOString();

      if (repo && typeof repo.saveTikTokOAuthTokens === "function") {
        try {
          await repo.saveTikTokOAuthTokens({
            refreshToken: nextRefreshToken,
            accessToken: nextAccessToken,
            accessTokenExpiresAt: nextExpiresAt,
            openId: refreshed.open_id ?? stored?.openId ?? null,
            scope: refreshed.scope ?? stored?.scope ?? envCfg.tiktokScopes,
            refreshExpiresIn:
              refreshed.refresh_expires_in ?? stored?.refreshExpiresIn ?? null,
          });
        } catch {
          // Best-effort persistence
        }
      }

      return {
        accessToken: nextAccessToken,
        refreshTokenUsed: nextRefreshToken,
      };
    }

    if (envCfg.tiktokAccessToken) {
      return {
        accessToken: envCfg.tiktokAccessToken,
        refreshTokenUsed: null,
      };
    }

    return null;
  }

  async function withValidAccessToken<T>(
    envCfg: WebEnv,
    repo: WebRepository | null,
    operation: (accessToken: string) => Promise<T>,
  ): Promise<{ ok: true; data: T } | { ok: false; connected: false }> {
    const resolved = await resolveAccessToken(envCfg, repo, false);
    if (!resolved) {
      return { ok: false, connected: false };
    }
    try {
      const data = await operation(resolved.accessToken);
      return { ok: true, data };
    } catch (err) {
      if (
        err instanceof TikTokApiError &&
        (err.code === "access_token_invalid" || err.httpStatus === 401)
      ) {
        const refreshed = await resolveAccessToken(envCfg, repo, true);
        if (!refreshed) {
          return { ok: false, connected: false };
        }
        const data = await operation(refreshed.accessToken);
        return { ok: true, data };
      }
      throw err;
    }
  }

  async function creatorInfo(_req: NextRequest): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepo(envCfg);

    try {
      const result = await withValidAccessToken(envCfg, repo, (token) =>
        queryTikTokCreatorInfo(token, getFetch()),
      );
      if (!result.ok) {
        return NextResponse.json(
          {
            connected: false,
            error:
              "TikTok account is not connected yet. Connect your TikTok account in Settings first.",
          },
          { status: 200 },
        );
      }

      return NextResponse.json(
        {
          connected: true,
          creatorInfo: result.data,
        },
        { status: 200 },
      );
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to query TikTok creator information.";
      const status =
        err instanceof TikTokApiError && err.httpStatus === 401 ? 401 : 502;
      return NextResponse.json(
        {
          connected: status !== 401,
          error: message,
        },
        { status },
      );
    }
  }

  async function directPost(req: NextRequest): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepo(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase is not configured on the server." },
        { status: 503 },
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 },
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const clipId = typeof body.clipId === "string" ? body.clipId.trim() : "";
    if (!clipId) {
      return NextResponse.json(
        { error: "clipId is required." },
        { status: 400 },
      );
    }

    const clip = await repo.getClip(clipId);
    if (!clip) {
      return NextResponse.json(
        { error: "Clip not found." },
        { status: 404 },
      );
    }

    if (clip.validation_status === "REJECTED") {
      return NextResponse.json(
        { error: "Rejected clips cannot be published to TikTok." },
        { status: 409 },
      );
    }

    const input: TikTokDirectPostInput = {
      title: typeof body.title === "string" ? body.title : "",
      privacyLevel:
        typeof body.privacyLevel === "string" ? body.privacyLevel : "",
      allowComment: Boolean(body.allowComment),
      allowDuet: Boolean(body.allowDuet),
      allowStitch: Boolean(body.allowStitch),
      commercialContentEnabled: Boolean(body.commercialContentEnabled),
      brandOrganic: Boolean(body.brandOrganic),
      brandContent: Boolean(body.brandContent),
      consentAccepted: Boolean(body.consentAccepted),
    };

    const rawDuration = Number(body.videoDurationSec);
    const clipDurationSec =
      Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : Math.max(0, clip.end_time - clip.start_time);

    try {
      const creatorInfoResult = await withValidAccessToken(
        envCfg,
        repo,
        (token) => queryTikTokCreatorInfo(token, getFetch()),
      );
      if (!creatorInfoResult.ok) {
        return NextResponse.json(
          {
            error:
              "TikTok account is not connected. Please connect your account in TikTok Settings first.",
          },
          { status: 401 },
        );
      }

      const nowIso = getNow().toISOString();
      const validation = validateTikTokDirectPostInput(
        input,
        creatorInfoResult.data,
        clipDurationSec,
        nowIso,
      );
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }

      const publicBaseUrl = resolvePublicBaseUrl(req, envCfg);
      const signingSecret = resolveMediaSigningSecret(envCfg);
      const shouldUsePullFromUrl =
        envCfg.tiktokUploadSource === "PULL_FROM_URL" &&
        !isLocalhostUrl(publicBaseUrl) &&
        Boolean(signingSecret);

      const postInfo = {
        title: validation.title,
        privacy_level: validation.settings.privacy_level,
        disable_comment: validation.settings.disable_comment,
        disable_duet: validation.settings.disable_duet,
        disable_stitch: validation.settings.disable_stitch,
        brand_organic_toggle: validation.settings.brand_organic_toggle,
        brand_content_toggle: validation.settings.brand_content_toggle,
        ...(typeof clip.cover_timestamp_ms === "number" &&
        clip.cover_timestamp_ms >= 0
          ? { video_cover_timestamp_ms: Math.floor(clip.cover_timestamp_ms) }
          : {}),
      };

      let publishId = "";
      if (shouldUsePullFromUrl && signingSecret) {
        const signedMediaUrl = await signTikTokMediaUrl({
          baseUrl: publicBaseUrl,
          clipId: clip.id,
          secret: signingSecret,
          ttlSec: 1800,
          nowSec: Math.floor(getNow().getTime() / 1000),
        });

        const initRes = await withValidAccessToken(envCfg, repo, (token) =>
          initTikTokDirectPost(
            {
              accessToken: token,
              postInfo,
              sourceInfo: {
                source: "PULL_FROM_URL",
                video_url: signedMediaUrl,
              },
            },
            getFetch(),
          ),
        );
        if (!initRes.ok) {
          return NextResponse.json(
            { error: "TikTok authorization expired. Please reconnect your account." },
            { status: 401 },
          );
        }
        publishId = initRes.data.publish_id;
      } else {
        // FILE_UPLOAD fallback (used on localhost or when TIKTOK_UPLOAD_SOURCE=FILE_UPLOAD)
        let bytes: Uint8Array;
        if (envCfg.hasR2 && clip.r2_object_key.trim()) {
          const streamFn = deps?.getR2ObjectStreamFn ?? getR2ObjectStream;
          const obj = await streamFn(clip.r2_object_key, { env: envCfg });
          if (!obj.body) {
            throw new Error("Could not read video bytes from Cloudflare R2.");
          }
          bytes = await readStreamToUint8Array(obj.body);
        } else {
          const videoResp = await getFetch()(clip.video_url);
          if (!videoResp.ok) {
            throw new Error(
              `Failed to fetch video bytes for upload (HTTP ${videoResp.status}).`,
            );
          }
          bytes = new Uint8Array(await videoResp.arrayBuffer());
        }

        const sourceInfo = buildTikTokFileUploadSourceInfo(bytes.byteLength);
        const initRes = await withValidAccessToken(envCfg, repo, (token) =>
          initTikTokDirectPost(
            {
              accessToken: token,
              postInfo,
              sourceInfo,
            },
            getFetch(),
          ),
        );
        if (!initRes.ok) {
          return NextResponse.json(
            { error: "TikTok authorization expired. Please reconnect your account." },
            { status: 401 },
          );
        }
        publishId = initRes.data.publish_id;
        if (!initRes.data.upload_url) {
          throw new Error("TikTok FILE_UPLOAD init did not return upload_url.");
        }
        await uploadTikTokVideoChunks(
          {
            uploadUrl: initRes.data.upload_url,
            bytes,
            chunkSize:
              sourceInfo.source === "FILE_UPLOAD"
                ? sourceInfo.chunk_size
                : bytes.byteLength,
          },
          getFetch(),
        );
      }

      const nextResults: Record<string, unknown> = {
        ...(clip.publish_results ?? {}),
        tiktok: {
          status: "PROCESSING",
          external_id: publishId,
          url: null,
          error: null,
          updated_at: nowIso,
        },
      };

      const updatedClip: ClipItem = await repo.updateClip(clip.id, {
        tiktok_caption: validation.title || null,
        tiktok_post_settings: validation.settings,
        publish_results: nextResults,
        validated_at: clip.validated_at ?? nowIso,
      });

      return NextResponse.json(
        {
          ok: true,
          publishId,
          status: "PROCESSING",
          processingNotice: TIKTOK_PROCESSING_NOTICE,
          item: updatedClip,
        },
        { status: 200 },
      );
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to submit video to TikTok Direct Post API.";
      const status =
        err instanceof TikTokApiError && err.httpStatus >= 400 && err.httpStatus < 500
          ? err.httpStatus
          : 502;
      return NextResponse.json({ error: message }, { status });
    }
  }

  async function publishStatus(req: NextRequest): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepo(envCfg);

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 },
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const clipId = typeof body.clipId === "string" ? body.clipId.trim() : "";
    const publishId =
      typeof body.publishId === "string" ? body.publishId.trim() : "";

    if (!publishId) {
      return NextResponse.json(
        { error: "publishId is required." },
        { status: 400 },
      );
    }

    try {
      const statusRes = await withValidAccessToken(envCfg, repo, (token) =>
        fetchTikTokPublishStatus(token, publishId, getFetch()),
      );
      if (!statusRes.ok) {
        return NextResponse.json(
          { error: "TikTok account is not connected." },
          { status: 401 },
        );
      }

      const ttStatus = statusRes.data.status;
      const failReason = statusRes.data.failReason;
      const publicPostIds = statusRes.data.publicPostIds;
      const nowIso = getNow().toISOString();

      let updatedItem: ClipItem | null = null;
      if (repo && clipId) {
        const clip = await repo.getClip(clipId);
        if (clip) {
          const nextResults: Record<string, unknown> = {
            ...(clip.publish_results ?? {}),
          };

          if (
            ttStatus === "PUBLISH_COMPLETE" ||
            ttStatus === "SEND_TO_USER_INBOX"
          ) {
            const creatorUsername =
              clip.tiktok_post_settings?.creator_username?.trim() || null;
            const postId = publicPostIds[0] ?? null;
            const postUrl =
              creatorUsername && postId
                ? `https://www.tiktok.com/@${creatorUsername}/video/${postId}`
                : null;

            nextResults.tiktok = {
              status: "PUBLISHED",
              external_id: publishId,
              url: postUrl,
              error: null,
              updated_at: nowIso,
            };

            const allDone = areAllTargetPlatformsDone(
              clip.target_platforms,
              nextResults,
            );
            updatedItem = await repo.updateClip(clip.id, {
              publish_results: nextResults,
              ...(allDone ? { validation_status: "PUBLISHED" } : {}),
            });
          } else if (ttStatus === "FAILED") {
            nextResults.tiktok = {
              status: "FAILED",
              external_id: publishId,
              url: null,
              error: failReason || "TikTok publish failed.",
              updated_at: nowIso,
            };
            updatedItem = await repo.updateClip(clip.id, {
              publish_results: nextResults,
            });
          } else {
            nextResults.tiktok = {
              status: "PROCESSING",
              external_id: publishId,
              url: null,
              error: null,
              updated_at: nowIso,
            };
            updatedItem = await repo.updateClip(clip.id, {
              publish_results: nextResults,
            });
          }
        }
      }

      return NextResponse.json(
        {
          ok: true,
          publishId,
          status: ttStatus,
          failReason,
          publicPostIds,
          uploadedBytes: statusRes.data.uploadedBytes,
          item: updatedItem,
        },
        { status: 200 },
      );
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to fetch TikTok publish status.";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  async function mediaProxy(
    req: NextRequest,
    context: MediaRouteContext,
  ): Promise<NextResponse> {
    const envCfg = getEnv();
    const signingSecret = resolveMediaSigningSecret(envCfg);
    if (!signingSecret) {
      return NextResponse.json(
        { error: "Media signing secret not configured." },
        { status: 503 },
      );
    }

    const params = await context.params;
    const clipId = typeof params?.id === "string" ? params.id.trim() : "";
    const exp = req.nextUrl.searchParams.get("exp");
    const sig = req.nextUrl.searchParams.get("sig");

    const valid = await verifyTikTokMediaSignature({
      clipId,
      exp,
      sig,
      secret: signingSecret,
      nowSec: Math.floor(getNow().getTime() / 1000),
    });

    if (!valid) {
      return NextResponse.json(
        { error: "Invalid or expired media signature." },
        { status: 403 },
      );
    }

    const repo = resolveRepo(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase not configured." },
        { status: 503 },
      );
    }

    const clip = await repo.getClip(clipId);
    if (!clip) {
      return NextResponse.json({ error: "Clip not found." }, { status: 404 });
    }

    const isHead = req.method.toUpperCase() === "HEAD";
    const rangeHeader = req.headers.get("range");

    try {
      if (envCfg.hasR2 && clip.r2_object_key.trim()) {
        const streamFn = deps?.getR2ObjectStreamFn ?? getR2ObjectStream;
        const result: R2ObjectStreamResult = await streamFn(
          clip.r2_object_key,
          {
            env: envCfg,
            range: rangeHeader,
            headOnly: isHead,
          },
        );
        const headers = new Headers({
          "Content-Type": result.contentType || "video/mp4",
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, max-age=300",
        });
        if (result.contentLength !== null) {
          headers.set("Content-Length", String(result.contentLength));
        }
        if (result.contentRange) {
          headers.set("Content-Range", result.contentRange);
        }
        return new NextResponse(isHead ? null : result.body, {
          status: result.status,
          headers,
        });
      }

      // Fallback: stream from clip.video_url
      const upstreamHeaders = new Headers();
      if (rangeHeader) {
        upstreamHeaders.set("Range", rangeHeader);
      }
      const upstream = await getFetch()(clip.video_url, {
        method: isHead ? "HEAD" : "GET",
        headers: upstreamHeaders,
      });
      if (!upstream.ok && upstream.status !== 206) {
        return NextResponse.json(
          { error: `Upstream media error (${upstream.status}).` },
          { status: 502 },
        );
      }
      const headers = new Headers({
        "Content-Type": upstream.headers.get("content-type") || "video/mp4",
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=300",
      });
      const len = upstream.headers.get("content-length");
      if (len) headers.set("Content-Length", len);
      const cr = upstream.headers.get("content-range");
      if (cr) headers.set("Content-Range", cr);

      return new NextResponse(isHead ? null : upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to stream clip media.";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  return {
    creatorInfo,
    directPost,
    publishStatus,
    mediaProxy,
  };
}
