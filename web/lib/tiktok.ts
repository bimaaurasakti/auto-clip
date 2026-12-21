export const TIKTOK_OAUTH_COOKIE_NAME = "autoclip_tiktok_oauth";
export const TIKTOK_OAUTH_COOKIE_MAX_AGE_SEC = 600;
export const TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
export const DEFAULT_TIKTOK_SCOPES =
  "user.info.basic,video.upload,video.publish,video.list";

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
