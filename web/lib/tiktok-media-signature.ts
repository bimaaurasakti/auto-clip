const DEFAULT_MEDIA_URL_TTL_SEC = 1800;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmacBase64Url(
  payload: string,
  secret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function signTikTokMediaUrl(params: {
  baseUrl: string;
  clipId: string;
  secret: string;
  ttlSec?: number;
  nowSec?: number;
}): Promise<string> {
  const base = params.baseUrl.trim().replace(/\/+$/, "");
  const clipId = params.clipId.trim();
  const secret = params.secret.trim();
  if (!base || !clipId || !secret) {
    throw new Error("baseUrl, clipId, and secret are required to sign TikTok media URL.");
  }

  const nowSec = Math.floor(params.nowSec ?? Date.now() / 1000);
  const ttlSec = Math.max(60, Math.floor(params.ttlSec ?? DEFAULT_MEDIA_URL_TTL_SEC));
  const exp = nowSec + ttlSec;
  const sig = await computeHmacBase64Url(`${clipId}.${exp}`, secret);
  return `${base}/api/tiktok/media/${encodeURIComponent(clipId)}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export async function verifyTikTokMediaSignature(params: {
  clipId: string;
  exp: string | null | undefined;
  sig: string | null | undefined;
  secret: string;
  nowSec?: number;
}): Promise<boolean> {
  const clipId = params.clipId.trim();
  const secret = params.secret.trim();
  const rawExp = typeof params.exp === "string" ? params.exp.trim() : "";
  const rawSig = typeof params.sig === "string" ? params.sig.trim() : "";

  if (!clipId || !secret || !rawExp || !rawSig) {
    return false;
  }

  if (!/^\d+$/.test(rawExp)) {
    return false;
  }

  const exp = Number(rawExp);
  const nowSec = Math.floor(params.nowSec ?? Date.now() / 1000);
  if (!Number.isSafeInteger(exp) || exp < nowSec) {
    return false;
  }

  const expected = await computeHmacBase64Url(`${clipId}.${exp}`, secret);
  return timingSafeEqualStrings(rawSig, expected);
}
