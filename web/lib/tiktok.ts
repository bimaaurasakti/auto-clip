import {
  TIKTOK_PRIVACY_LEVELS,
  type TikTokCreatorInfo,
  type TikTokPostSettings,
  type TikTokPrivacyLevel,
} from "@/lib/types";

export const TIKTOK_OAUTH_COOKIE_NAME = "autoclip_tiktok_oauth";
export const TIKTOK_OAUTH_COOKIE_MAX_AGE_SEC = 600;
export const TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TIKTOK_API_BASE = "https://open.tiktokapis.com/v2";
export const TIKTOK_TOKEN_URL = `${TIKTOK_API_BASE}/oauth/token/`;
export const TIKTOK_CREATOR_INFO_URL = `${TIKTOK_API_BASE}/post/publish/creator_info/query/`;
export const TIKTOK_DIRECT_POST_INIT_URL = `${TIKTOK_API_BASE}/post/publish/video/init/`;
export const TIKTOK_PUBLISH_STATUS_URL = `${TIKTOK_API_BASE}/post/publish/status/fetch/`;
export const DEFAULT_TIKTOK_SCOPES =
  "user.info.basic,video.upload,video.publish";

export const TIKTOK_MUSIC_USAGE_URL =
  "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
export const TIKTOK_BRANDED_CONTENT_POLICY_URL =
  "https://www.tiktok.com/legal/page/global/bc-policy/en";

export const TIKTOK_PRIVACY_LABELS: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: "Public (Everyone)",
  MUTUAL_FOLLOW_FRIENDS: "Friends (Mutual followers)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me (Private)",
};

export const TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP =
  "You need to indicate if your content promotes yourself, a third party, or both.";
export const TIKTOK_BRANDED_PRIVATE_TOOLTIP =
  "Branded content visibility cannot be set to private.";
export const TIKTOK_PROCESSING_NOTICE =
  "Your video has been submitted to TikTok. It may take a few minutes for the content to process and be visible on your TikTok profile.";

const TIKTOK_POSTING_CAP_ERROR_CODES = new Set([
  "spam_risk_too_many_posts",
  "spam_risk_user_banned_from_posting",
  "reached_active_user_cap",
  "spam_risk_too_many_pending_share",
]);

export interface TikTokOAuthCookiePayload {
  state: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface TikTokTokenResponse {
  access_token?: string;
  refresh_token?: string;
  open_id?: string;
  scope?: string;
  expires_in?: number;
  refresh_expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export interface TikTokDirectPostInput {
  title: string;
  privacyLevel: string;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  commercialContentEnabled: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
  consentAccepted: boolean;
}

export interface TikTokDirectPostInfoPayload {
  title: string;
  privacy_level: TikTokPrivacyLevel;
  disable_comment: boolean;
  disable_duet: boolean;
  disable_stitch: boolean;
  brand_organic_toggle: boolean;
  brand_content_toggle: boolean;
  video_cover_timestamp_ms?: number;
}

export type TikTokSourceInfoPayload =
  | {
      source: "PULL_FROM_URL";
      video_url: string;
    }
  | {
      source: "FILE_UPLOAD";
      video_size: number;
      chunk_size: number;
      total_chunk_count: number;
    };

export interface TikTokDirectPostInitResult {
  publish_id: string;
  upload_url?: string | null;
}

export interface TikTokPublishStatusResult {
  status: string;
  failReason: string | null;
  publicPostIds: string[];
  uploadedBytes: number | null;
}

export class TikTokApiError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "TikTokApiError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function stringToBase64Url(value: string): string {
  return bytesToBase64Url(new TextEncoder().encode(value));
}

function base64UrlToString(value: string): string | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function isTikTokPrivacyLevel(value: string): value is TikTokPrivacyLevel {
  return (TIKTOK_PRIVACY_LEVELS as readonly string[]).includes(value);
}

export function generateRandomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const codeVerifier = generateRandomToken(32);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export function buildTikTokAuthorizeUrl(params: {
  clientKey: string;
  redirectUri: string;
  scopes?: string;
  state: string;
  codeChallenge: string;
}): string {
  const search = new URLSearchParams({
    client_key: params.clientKey.trim(),
    response_type: "code",
    scope: (params.scopes ?? DEFAULT_TIKTOK_SCOPES).trim(),
    redirect_uri: params.redirectUri.trim(),
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${TIKTOK_AUTHORIZE_URL}?${search.toString()}`;
}

export function encodeOAuthCookieValue(
  payload: TikTokOAuthCookiePayload,
): string {
  return stringToBase64Url(JSON.stringify(payload));
}

export function decodeOAuthCookieValue(
  raw: string | undefined | null,
): TikTokOAuthCookiePayload | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const decoded = base64UrlToString(raw);
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as Partial<TikTokOAuthCookiePayload>;
    if (
      typeof parsed.state === "string" &&
      parsed.state.length > 0 &&
      typeof parsed.codeVerifier === "string" &&
      parsed.codeVerifier.length > 0 &&
      typeof parsed.redirectUri === "string" &&
      parsed.redirectUri.length > 0
    ) {
      return {
        state: parsed.state,
        codeVerifier: parsed.codeVerifier,
        redirectUri: parsed.redirectUri,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function exchangeTikTokAuthCode(
  params: {
    clientKey: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TikTokTokenResponse> {
  const body = new URLSearchParams({
    client_key: params.clientKey.trim(),
    client_secret: params.clientSecret.trim(),
    code: params.code.trim(),
    grant_type: "authorization_code",
    redirect_uri: params.redirectUri.trim(),
    code_verifier: params.codeVerifier,
  });

  const resp = await fetchFn(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  const payload = (await resp.json().catch(() => ({}))) as TikTokTokenResponse;

  if (!resp.ok) {
    const msg =
      payload.error_description ||
      payload.error ||
      `TikTok token endpoint returned HTTP ${resp.status}.`;
    throw new Error(msg);
  }

  if (payload.error) {
    throw new Error(payload.error_description || payload.error);
  }

  if (!payload.refresh_token) {
    throw new Error("TikTok response did not include refresh_token.");
  }

  return payload;
}

export async function refreshTikTokAccessToken(
  params: {
    clientKey: string;
    clientSecret: string;
    refreshToken: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TikTokTokenResponse> {
  const body = new URLSearchParams({
    client_key: params.clientKey.trim(),
    client_secret: params.clientSecret.trim(),
    grant_type: "refresh_token",
    refresh_token: params.refreshToken.trim(),
  });

  const resp = await fetchFn(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  const payload = (await resp.json().catch(() => ({}))) as TikTokTokenResponse;

  if (!resp.ok || payload.error) {
    const code = payload.error || `http_${resp.status}`;
    const msg =
      payload.error_description ||
      payload.error ||
      `TikTok token refresh returned HTTP ${resp.status}.`;
    throw new TikTokApiError(code, msg, resp.status);
  }

  if (!payload.access_token) {
    throw new TikTokApiError(
      "missing_access_token",
      "TikTok token refresh response missing access_token.",
      502,
    );
  }

  return payload;
}

interface TikTokEnvelope<T> {
  data?: T;
  error?: {
    code?: string;
    message?: string;
    log_id?: string;
  };
}

export async function queryTikTokCreatorInfo(
  accessToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<TikTokCreatorInfo> {
  const resp = await fetchFn(TIKTOK_CREATOR_INFO_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken.trim()}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({}),
  });

  const payload = (await resp.json().catch(() => ({}))) as TikTokEnvelope<{
    creator_avatar_url?: string;
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: unknown;
    comment_disabled?: unknown;
    duet_disabled?: unknown;
    stitch_disabled?: unknown;
    max_video_post_duration_sec?: unknown;
  }>;

  const errCode = String(payload.error?.code ?? "").trim();
  const errMsg = String(payload.error?.message ?? "").trim();

  if (errCode && errCode !== "ok") {
    if (TIKTOK_POSTING_CAP_ERROR_CODES.has(errCode)) {
      return {
        creator_avatar_url: payload.data?.creator_avatar_url ?? null,
        creator_username: payload.data?.creator_username ?? null,
        creator_nickname:
          payload.data?.creator_nickname ||
          payload.data?.creator_username ||
          "TikTok Creator",
        privacy_level_options: [],
        comment_disabled: true,
        duet_disabled: true,
        stitch_disabled: true,
        max_video_post_duration_sec: 0,
        can_post: false,
        cannot_post_reason:
          errMsg ||
          "You cannot make more posts to TikTok at this moment. Please try again later.",
      };
    }
    throw new TikTokApiError(
      errCode,
      errMsg || `TikTok creator_info error (${errCode})`,
      resp.status >= 400 ? resp.status : 502,
    );
  }

  if (!resp.ok) {
    throw new TikTokApiError(
      `http_${resp.status}`,
      errMsg || `TikTok creator_info returned HTTP ${resp.status}.`,
      resp.status,
    );
  }

  const data = payload.data ?? {};
  const rawOptions = Array.isArray(data.privacy_level_options)
    ? data.privacy_level_options
    : [];
  const privacyOptions = rawOptions
    .map((item) => String(item).trim().toUpperCase())
    .filter(isTikTokPrivacyLevel);

  const maxDuration = Number(data.max_video_post_duration_sec);
  const nickname =
    typeof data.creator_nickname === "string" && data.creator_nickname.trim()
      ? data.creator_nickname.trim()
      : typeof data.creator_username === "string" && data.creator_username.trim()
        ? data.creator_username.trim()
        : "TikTok Creator";

  return {
    creator_avatar_url:
      typeof data.creator_avatar_url === "string" &&
      data.creator_avatar_url.trim()
        ? data.creator_avatar_url.trim()
        : null,
    creator_username:
      typeof data.creator_username === "string" && data.creator_username.trim()
        ? data.creator_username.trim()
        : null,
    creator_nickname: nickname,
    privacy_level_options: privacyOptions,
    comment_disabled: Boolean(data.comment_disabled),
    duet_disabled: Boolean(data.duet_disabled),
    stitch_disabled: Boolean(data.stitch_disabled),
    max_video_post_duration_sec:
      Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : 600,
    can_post: privacyOptions.length > 0,
    cannot_post_reason:
      privacyOptions.length > 0
        ? null
        : "Your TikTok account cannot publish right now. Please try again later.",
  };
}

export async function initTikTokDirectPost(
  params: {
    accessToken: string;
    postInfo: TikTokDirectPostInfoPayload;
    sourceInfo: TikTokSourceInfoPayload;
  },
  fetchFn: typeof fetch = fetch,
): Promise<TikTokDirectPostInitResult> {
  const resp = await fetchFn(TIKTOK_DIRECT_POST_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken.trim()}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({
      post_info: params.postInfo,
      source_info: params.sourceInfo,
    }),
  });

  const payload = (await resp.json().catch(() => ({}))) as TikTokEnvelope<{
    publish_id?: string;
    upload_url?: string;
  }>;

  const errCode = String(payload.error?.code ?? "").trim();
  const errMsg = String(payload.error?.message ?? "").trim();

  if (errCode && errCode !== "ok") {
    throw new TikTokApiError(
      errCode,
      errMsg || `TikTok Direct Post init error (${errCode})`,
      resp.status >= 400 ? resp.status : 502,
    );
  }

  if (!resp.ok) {
    throw new TikTokApiError(
      `http_${resp.status}`,
      errMsg || `TikTok Direct Post init returned HTTP ${resp.status}.`,
      resp.status,
    );
  }

  const publishId = String(payload.data?.publish_id ?? "").trim();
  if (!publishId) {
    throw new TikTokApiError(
      "missing_publish_id",
      "TikTok Direct Post init response missing publish_id.",
      502,
    );
  }

  return {
    publish_id: publishId,
    upload_url: payload.data?.upload_url ?? null,
  };
}

const SINGLE_CHUNK_MAX_BYTES = 64 * 1024 * 1024;
const MULTI_CHUNK_SIZE_BYTES = 10 * 1024 * 1024;

export function buildTikTokFileUploadSourceInfo(
  videoSizeBytes: number,
): TikTokSourceInfoPayload {
  if (!Number.isFinite(videoSizeBytes) || videoSizeBytes <= 0) {
    throw new Error("Video size must be greater than zero for FILE_UPLOAD.");
  }
  if (videoSizeBytes <= SINGLE_CHUNK_MAX_BYTES) {
    return {
      source: "FILE_UPLOAD",
      video_size: videoSizeBytes,
      chunk_size: videoSizeBytes,
      total_chunk_count: 1,
    };
  }
  const totalChunks = Math.ceil(videoSizeBytes / MULTI_CHUNK_SIZE_BYTES);
  return {
    source: "FILE_UPLOAD",
    video_size: videoSizeBytes,
    chunk_size: MULTI_CHUNK_SIZE_BYTES,
    total_chunk_count: totalChunks,
  };
}

export async function uploadTikTokVideoChunks(
  params: {
    uploadUrl: string;
    bytes: Uint8Array;
    chunkSize: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const total = params.bytes.byteLength;
  let offset = 0;
  while (offset < total) {
    const endExclusive = Math.min(total, offset + params.chunkSize);
    const slice = params.bytes.slice(offset, endExclusive);
    const endInclusive = endExclusive - 1;
    const resp = await fetchFn(params.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(slice.byteLength),
        "Content-Range": `bytes ${offset}-${endInclusive}/${total}`,
      },
      body: slice,
    });
    if (!resp.ok) {
      throw new TikTokApiError(
        `upload_http_${resp.status}`,
        `TikTok video chunk upload failed with HTTP ${resp.status}.`,
        resp.status,
      );
    }
    offset = endExclusive;
  }
}

export async function fetchTikTokPublishStatus(
  accessToken: string,
  publishId: string,
  fetchFn: typeof fetch = fetch,
): Promise<TikTokPublishStatusResult> {
  const resp = await fetchFn(TIKTOK_PUBLISH_STATUS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken.trim()}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({ publish_id: publishId.trim() }),
  });

  const payload = (await resp.json().catch(() => ({}))) as TikTokEnvelope<{
    status?: string;
    fail_reason?: string;
    publicaly_available_post_id?: unknown;
    uploaded_bytes?: unknown;
  }>;

  const errCode = String(payload.error?.code ?? "").trim();
  const errMsg = String(payload.error?.message ?? "").trim();

  if (errCode && errCode !== "ok") {
    throw new TikTokApiError(
      errCode,
      errMsg || `TikTok publish status error (${errCode})`,
      resp.status >= 400 ? resp.status : 502,
    );
  }

  if (!resp.ok) {
    throw new TikTokApiError(
      `http_${resp.status}`,
      errMsg || `TikTok publish status returned HTTP ${resp.status}.`,
      resp.status,
    );
  }

  const data = payload.data ?? {};
  const rawPostIds = Array.isArray(data.publicaly_available_post_id)
    ? data.publicaly_available_post_id.map((id) => String(id))
    : [];

  return {
    status: String(data.status ?? "PROCESSING_UPLOAD").toUpperCase(),
    failReason:
      typeof data.fail_reason === "string" && data.fail_reason.trim()
        ? data.fail_reason.trim()
        : null,
    publicPostIds: rawPostIds,
    uploadedBytes:
      typeof data.uploaded_bytes === "number" ? data.uploaded_bytes : null,
  };
}

export function validateTikTokDirectPostInput(
  input: TikTokDirectPostInput,
  creatorInfo: TikTokCreatorInfo,
  clipDurationSec: number,
  nowIso: string = new Date().toISOString(),
):
  | { ok: true; title: string; settings: TikTokPostSettings }
  | { ok: false; error: string } {
  // Point 1b: Creator posting cap / restriction check
  if (!creatorInfo.can_post) {
    return {
      ok: false,
      error:
        creatorInfo.cannot_post_reason ||
        "You cannot make more posts to TikTok at this moment. Please try again later.",
    };
  }

  // Point 1c: Max video duration validation
  if (
    creatorInfo.max_video_post_duration_sec > 0 &&
    Number.isFinite(clipDurationSec) &&
    clipDurationSec > creatorInfo.max_video_post_duration_sec
  ) {
    return {
      ok: false,
      error: `Video duration (${Math.round(clipDurationSec)}s) exceeds your TikTok account limit (${creatorInfo.max_video_post_duration_sec}s). Please trim the clip before posting.`,
    };
  }

  // Point 2b: Privacy level must be explicitly selected and in creator_info options
  const privacyRaw = String(input.privacyLevel ?? "").trim().toUpperCase();
  if (!privacyRaw || !isTikTokPrivacyLevel(privacyRaw)) {
    return {
      ok: false,
      error: "Please select a privacy level before posting to TikTok.",
    };
  }
  if (!creatorInfo.privacy_level_options.includes(privacyRaw)) {
    return {
      ok: false,
      error: `Selected privacy level (${privacyRaw}) is not available for this TikTok account.`,
    };
  }

  // Point 3a: Commercial content disclosure
  const commercialEnabled = Boolean(input.commercialContentEnabled);
  const brandOrganic = commercialEnabled && Boolean(input.brandOrganic);
  const brandContent = commercialEnabled && Boolean(input.brandContent);

  if (commercialEnabled && !brandOrganic && !brandContent) {
    return {
      ok: false,
      error: TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP,
    };
  }

  // Point 3b: Branded content cannot be set to private (SELF_ONLY)
  if (brandContent && privacyRaw === "SELF_ONLY") {
    return {
      ok: false,
      error: TIKTOK_BRANDED_PRIVATE_TOOLTIP,
    };
  }

  // Point 4 & 5c: Explicit user consent required
  if (!input.consentAccepted) {
    return {
      ok: false,
      error: "Explicit consent to TikTok's publishing policies is required.",
    };
  }

  // Point 2c: Respect creator-disabled interactions & invert UI allow -> API disable
  const effectiveAllowComment = creatorInfo.comment_disabled
    ? false
    : Boolean(input.allowComment);
  const effectiveAllowDuet = creatorInfo.duet_disabled
    ? false
    : Boolean(input.allowDuet);
  const effectiveAllowStitch = creatorInfo.stitch_disabled
    ? false
    : Boolean(input.allowStitch);

  const title = String(input.title ?? "").trim().slice(0, 2200);
  const policyVersion: TikTokPostSettings["consent_policy_version"] =
    brandContent ? "branded_and_music" : "music_only";

  return {
    ok: true,
    title,
    settings: {
      privacy_level: privacyRaw,
      disable_comment: !effectiveAllowComment,
      disable_duet: !effectiveAllowDuet,
      disable_stitch: !effectiveAllowStitch,
      brand_organic_toggle: brandOrganic,
      brand_content_toggle: brandContent,
      creator_nickname: creatorInfo.creator_nickname,
      creator_username: creatorInfo.creator_username,
      consent_accepted_at: nowIso,
      consent_policy_version: policyVersion,
    },
  };
}
