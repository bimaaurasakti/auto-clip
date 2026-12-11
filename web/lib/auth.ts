export const SESSION_COOKIE_NAME = "autoclip_session";
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (604800s)

const encoder = new TextEncoder();

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const byteA = i < a.length ? a[i] : 0;
    const byteB = i < b.length ? b[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function signHmacSha256Hex(payload: string, secret: string): Promise<string> {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    encoder.encode(payload),
  );
  return bytesToHex(new Uint8Array(signature));
}

export function verifyAdminPassword(input: string, expected: string): boolean {
  const inputBytes = encoder.encode(input);
  const expectedBytes = encoder.encode(expected);
  const matches = constantTimeEqualBytes(inputBytes, expectedBytes);
  return matches && expectedBytes.length > 0;
}

export async function createSessionToken(
  secret: string,
  nowMs: number = Date.now(),
  ttlMs: number = DEFAULT_SESSION_TTL_MS,
): Promise<string> {
  if (!secret || secret.trim().length === 0) {
    throw new Error("SESSION_SECRET wajib diisi untuk membuat session token.");
  }
  const issuedAt = Math.trunc(nowMs);
  const expiresAt = Math.trunc(nowMs + ttlMs);
  const payload = `${issuedAt}.${expiresAt}`;
  const signatureHex = await signHmacSha256Hex(payload, secret);
  return `${payload}.${signatureHex}`;
}

export async function verifySessionToken(
  token: string | undefined | null,
  secret: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!token || typeof token !== "string" || !secret || secret.trim().length === 0) {
    return false;
  }

  const segments = token.split(".");
  if (segments.length !== 3) {
    return false;
  }

  const [issuedAtRaw, expiresAtRaw, signatureHex] = segments;
  if (!/^\d+$/.test(issuedAtRaw) || !/^\d+$/.test(expiresAtRaw)) {
    return false;
  }
  if (!/^[0-9a-f]{64}$/.test(signatureHex)) {
    return false;
  }

  const issuedAt = Number(issuedAtRaw);
  const expiresAt = Number(expiresAtRaw);
  if (
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < issuedAt
  ) {
    return false;
  }

  const expectedHex = await signHmacSha256Hex(`${issuedAtRaw}.${expiresAtRaw}`, secret);
  const validSignature = constantTimeEqualBytes(
    encoder.encode(signatureHex),
    encoder.encode(expectedHex),
  );
  if (!validSignature) {
    return false;
  }

  if (nowMs > expiresAt) {
    return false;
  }

  return true;
}
