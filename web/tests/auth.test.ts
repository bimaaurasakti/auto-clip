import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifyAdminPassword,
  verifySessionToken,
} from "@/lib/auth";
import { createLoginHandler } from "@/lib/handlers/auth";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import {
  config as middlewareConfig,
  handleAuthMiddleware,
  middleware,
} from "@/middleware";
import { getWebEnv } from "@/lib/env";

const TEST_SECRET = "0123456789abcdef0123456789abcdef";

function extractCookieValue(setCookieHeader: string, cookieName: string): string | null {
  const prefix = `${cookieName}=`;
  const parts = setCookieHeader.split(";").map((part) => part.trim());
  const first = parts.find((part) => part.startsWith(prefix));
  return first ? decodeURIComponent(first.slice(prefix.length)) : null;
}

describe("lib/auth session tokens (Web Crypto HMAC-SHA256)", () => {
  it("creates and verifies a valid <issuedAt>.<expiresAt>.<hexSignature> token", async () => {
    const nowMs = 1_700_000_000_000;
    const ttlMs = 60_000;
    const token = await createSessionToken(TEST_SECRET, nowMs, ttlMs);

    const segments = token.split(".");
    expect(segments).toHaveLength(3);
    expect(segments[0]).toBe(String(nowMs));
    expect(segments[1]).toBe(String(nowMs + ttlMs));
    expect(segments[2]).toMatch(/^[0-9a-f]{64}$/);

    await expect(verifySessionToken(token, TEST_SECRET, nowMs)).resolves.toBe(true);
    await expect(verifySessionToken(token, TEST_SECRET, nowMs + ttlMs)).resolves.toBe(true);
  });

  it("exports expected session constants", () => {
    expect(SESSION_COOKIE_NAME).toBe("autoclip_session");
    expect(DEFAULT_SESSION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("rejects tampered tokens, wrong secrets, malformed tokens, empty tokens, and expired tokens", async () => {
    const nowMs = 1_700_000_000_000;
    const ttlMs = 60_000;
    const token = await createSessionToken(TEST_SECRET, nowMs, ttlMs);
    const [issuedAt, expiresAt, sig] = token.split(".");

    // Tampered payload
    const extendedExpiry = `${issuedAt}.${Number(expiresAt) + 10_000}.${sig}`;
    await expect(verifySessionToken(extendedExpiry, TEST_SECRET, nowMs)).resolves.toBe(false);

    // Tampered signature
    const flippedFirstChar = sig[0] === "a" ? "b" : "a";
    const tamperedSig = `${issuedAt}.${expiresAt}.${flippedFirstChar}${sig.slice(1)}`;
    await expect(verifySessionToken(tamperedSig, TEST_SECRET, nowMs)).resolves.toBe(false);

    // Wrong secret
    await expect(verifySessionToken(token, "wrong-secret-value", nowMs)).resolves.toBe(false);

    // Empty secret
    await expect(verifySessionToken(token, "", nowMs)).resolves.toBe(false);

    // Malformed & empty tokens
    await expect(verifySessionToken("", TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken(null, TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken(undefined, TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken("not-a-valid-token", TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken(`abc.def.${sig}`, TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken(`${issuedAt}.${expiresAt}.short`, TEST_SECRET, nowMs)).resolves.toBe(false);
    await expect(verifySessionToken(`${issuedAt}.${expiresAt}.${sig}.extra`, TEST_SECRET, nowMs)).resolves.toBe(false);

    // Expired token (nowMs > expiresAt)
    await expect(verifySessionToken(token, TEST_SECRET, nowMs + ttlMs + 1)).resolves.toBe(false);

    // Creating token with empty secret rejects
    await expect(createSessionToken("")).rejects.toThrow();
  });
});

describe("verifyAdminPassword", () => {
  it("matches identical non-empty passwords and rejects empty or mismatched inputs", () => {
    expect(verifyAdminPassword("super-secret-123", "super-secret-123")).toBe(true);
    expect(verifyAdminPassword("kunci-rahasia-🔐", "kunci-rahasia-🔐")).toBe(true);

    expect(verifyAdminPassword("super-secret-124", "super-secret-123")).toBe(false);
    expect(verifyAdminPassword("super-secret", "super-secret-123")).toBe(false);
    expect(verifyAdminPassword("super-secret-123-extra", "super-secret-123")).toBe(false);
    expect(verifyAdminPassword("", "super-secret-123")).toBe(false);
    expect(verifyAdminPassword("super-secret-123", "")).toBe(false);
    expect(verifyAdminPassword("", "")).toBe(false);
  });
});

describe("POST /api/auth/login & /api/auth/logout", () => {
  it("returns 503 when adminPassword or sessionSecret is missing", async () => {
    const missingPassHandler = createLoginHandler({
      adminPassword: null,
      sessionSecret: TEST_SECRET,
      isProduction: false,
    });
    const req1 = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "admin" }),
    });
    const res1 = await missingPassHandler(req1);
    expect(res1.status).toBe(503);
    const body1 = await res1.json();
    expect(body1.error).toBeTruthy();

    const missingSecretHandler = createLoginHandler({
      adminPassword: "admin",
      sessionSecret: null,
      isProduction: false,
    });
    const req2 = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "admin" }),
    });
    const res2 = await missingSecretHandler(req2);
    expect(res2.status).toBe(503);
    const body2 = await res2.json();
    expect(body2.error).toBeTruthy();
  });

  it("returns 401 with exact Indonesian error message on wrong password", async () => {
    const handler = createLoginHandler({
      adminPassword: "correct-password",
      sessionSecret: TEST_SECRET,
      isProduction: false,
    });

    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong-password" }),
    });

    const res = await handler(req);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      error: "Password admin tidak valid.",
    });
    expect(res.headers.get("set-cookie")).toBeNull();

    const malformedReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    const malformedRes = await handler(malformedReq);
    expect(malformedRes.status).toBe(400);
  });

  it("returns 200 and sets autoclip_session cookie (with Secure in production)", async () => {
    const devHandler = createLoginHandler({
      adminPassword: "correct-password",
      sessionSecret: TEST_SECRET,
      isProduction: false,
    });

    const devReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "correct-password" }),
    });

    const devRes = await devHandler(devReq);
    expect(devRes.status).toBe(200);
    await expect(devRes.json()).resolves.toEqual({ ok: true });

    const devCookie = devRes.headers.get("set-cookie") ?? "";
    expect(devCookie).toContain("autoclip_session=");
    expect(devCookie).toMatch(/HttpOnly/i);
    expect(devCookie).toMatch(/SameSite=Lax/i);
    expect(devCookie).toContain("Path=/");
    expect(devCookie).toContain("Max-Age=604800");
    expect(devCookie).not.toMatch(/;\s*Secure/i);

    const token = extractCookieValue(devCookie, SESSION_COOKIE_NAME);
    expect(token).toBeTruthy();
    await expect(verifySessionToken(token, TEST_SECRET)).resolves.toBe(true);

    // Production sets Secure attribute
    const prodHandler = createLoginHandler({
      adminPassword: "correct-password",
      sessionSecret: TEST_SECRET,
      isProduction: true,
    });
    const prodReq = new NextRequest("https://autoclip.example.com/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "correct-password" }),
    });
    const prodRes = await prodHandler(prodReq);
    expect(prodRes.status).toBe(200);
    const prodCookie = prodRes.headers.get("set-cookie") ?? "";
    expect(prodCookie).toMatch(/;\s*Secure/i);
  });

  it("clears autoclip_session cookie on POST /api/auth/logout", async () => {
    const req = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
    });
    const res = await logoutPost(req);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("autoclip_session=");
    expect(setCookie).toContain("Max-Age=0");
    expect(setCookie).toContain("Path=/");
  });
});

describe("middleware (handleAuthMiddleware)", () => {
  const configuredEnv = getWebEnv({
    NODE_ENV: "test",
    ADMIN_PASSWORD: "admin-password",
    SESSION_SECRET: TEST_SECRET,
  } as unknown as NodeJS.ProcessEnv);

  const unconfiguredEnv = getWebEnv({
    NODE_ENV: "test",
  } as unknown as NodeJS.ProcessEnv);

  it("exports expected Next.js matcher config", () => {
    expect(middlewareConfig).toEqual({
      matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
    });
  });

  it("allows /, /login, /terms, /privacy, /tiktok/callback, icons, TikTok verification txt, /api/auth/login, /_next/..., and /favicon.ico without cookie", async () => {
    const publicPaths = [
      "/",
      "/login",
      "/terms",
      "/privacy",
      "/tiktok/callback",
      "/app-icon.jpg",
      "/icon.jpg",
      "/tiktoklA2V1LdtQXKFRB4rF2ieaiw1S7CFnNYd.txt",
      "/api/auth/login",
      "/_next/static/chunks/main.js",
      "/favicon.ico",
    ];

    for (const path of publicPaths) {
      const req = new NextRequest(`http://localhost:3000${path}`);
      const res = await handleAuthMiddleware(req, configuredEnv);
      expect(res.headers.get("x-middleware-next")).toBe("1");

      // Also accessible when auth env is not configured yet
      const unauthRes = await handleAuthMiddleware(req, unconfiguredEnv);
      expect(unauthRes.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("returns 401 JSON { error: 'Unauthorized' } for protected /api/* when cookie is missing or invalid", async () => {
    const missingCookieReq = new NextRequest("http://localhost:3000/api/queue");
    const res1 = await handleAuthMiddleware(missingCookieReq, configuredEnv);
    expect(res1.status).toBe(401);
    await expect(res1.json()).resolves.toEqual({ error: "Unauthorized" });

    const invalidCookieReq = new NextRequest("http://localhost:3000/api/queue", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=invalid.token.value` },
    });
    const res2 = await handleAuthMiddleware(invalidCookieReq, configuredEnv);
    expect(res2.status).toBe(401);
    await expect(res2.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("redirects (307) UI pages (/review, /gallery, /settings/tiktok) to /login?next=<encodedPathname> when cookie is missing or invalid", async () => {
    for (const pathname of ["/review", "/gallery", "/settings/tiktok"]) {
      const req = new NextRequest(`http://localhost:3000${pathname}`);
      const res = await handleAuthMiddleware(req, configuredEnv);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(
        `http://localhost:3000/login?next=${encodeURIComponent(pathname)}`,
      );
    }
  });

  it("never bypasses auth when ADMIN_PASSWORD / SESSION_SECRET are unconfigured", async () => {
    const apiReq = new NextRequest("http://localhost:3000/api/queue");
    const apiRes = await handleAuthMiddleware(apiReq, unconfiguredEnv);
    expect(apiRes.status).toBe(503);
    await expect(apiRes.json()).resolves.toEqual({
      error: "Server auth belum dikonfigurasi (ADMIN_PASSWORD / SESSION_SECRET).",
    });

    const uiReq = new NextRequest("http://localhost:3000/review");
    const uiRes = await handleAuthMiddleware(uiReq, unconfiguredEnv);
    expect(uiRes.status).toBe(307);
    expect(uiRes.headers.get("location")).toBe(
      "http://localhost:3000/login?next=%2Freview",
    );
  });

  it("allows authenticated UI and API requests with a valid autoclip_session cookie", async () => {
    const validToken = await createSessionToken(TEST_SECRET);

    for (const pathname of ["/", "/review", "/gallery", "/api/queue"]) {
      const req = new NextRequest(`http://localhost:3000${pathname}`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${validToken}` },
      });
      const res = await handleAuthMiddleware(req, configuredEnv);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }

    // Exported default Next.js middleware entry point delegates cleanly
    const publicReq = new NextRequest("http://localhost:3000/login");
    const mwRes = await middleware(publicReq);
    expect(mwRes.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows HMAC-signed /api/tiktok/media/* without session cookie while protecting /api/tiktok/creator-info and /api/tiktok/direct-post", async () => {
    const mediaReq = new NextRequest(
      "https://auto-clip-lake.vercel.app/api/tiktok/media/clip-1?exp=1800000000&sig=abc",
    );
    const mediaRes = await handleAuthMiddleware(mediaReq, configuredEnv);
    expect(mediaRes.headers.get("x-middleware-next")).toBe("1");

    for (const protectedPath of [
      "/api/tiktok/creator-info",
      "/api/tiktok/direct-post",
      "/api/tiktok/publish-status",
    ]) {
      const req = new NextRequest(`https://auto-clip-lake.vercel.app${protectedPath}`);
      const res = await handleAuthMiddleware(req, configuredEnv);
      expect(res.status).toBe(401);
    }
  });
});
