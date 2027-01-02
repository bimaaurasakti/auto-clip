import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { getWebEnv } from "@/lib/env";
import { createTikTokOAuthHandlers } from "@/lib/handlers/tiktok";
import {
  TIKTOK_OAUTH_COOKIE_NAME,
  buildTikTokAuthorizeUrl,
  decodeOAuthCookieValue,
  encodeOAuthCookieValue,
  generatePkcePair,
} from "@/lib/tiktok";

function extractCookieValue(setCookieHeader: string, name: string): string | null {
  const prefix = `${name}=`;
  const parts = setCookieHeader.split(";").map((p) => p.trim());
  const match = parts.find((p) => p.startsWith(prefix));
  return match ? decodeURIComponent(match.slice(prefix.length)) : null;
}

describe("lib/tiktok helpers", () => {
  it("generates PKCE verifier/challenge and builds authorize URL", async () => {
    const { codeVerifier, codeChallenge } = await generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(40);
    expect(codeChallenge.length).toBeGreaterThanOrEqual(40);
    expect(codeVerifier).not.toBe(codeChallenge);

    const url = new URL(
      buildTikTokAuthorizeUrl({
        clientKey: "ck_demo",
        redirectUri: "https://auto-clip-lake.vercel.app/tiktok/callback",
        scopes: "user.info.basic,video.upload",
        state: "st_abc",
        codeChallenge,
      }),
    );

    expect(url.origin).toBe("https://www.tiktok.com");
    expect(url.searchParams.get("client_key")).toBe("ck_demo");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st_abc");
  });

  it("round-trips OAuth cookie payload and rejects invalid values", () => {
    const encoded = encodeOAuthCookieValue({
      state: "st_1",
      codeVerifier: "ver_1",
      redirectUri: "https://auto-clip-lake.vercel.app/tiktok/callback",
    });
    expect(decodeOAuthCookieValue(encoded)).toEqual({
      state: "st_1",
      codeVerifier: "ver_1",
      redirectUri: "https://auto-clip-lake.vercel.app/tiktok/callback",
    });
    expect(decodeOAuthCookieValue("not-valid")).toBeNull();
    expect(decodeOAuthCookieValue(undefined)).toBeNull();
  });
});

describe("TikTok OAuth handlers", () => {
  const configuredEnv = getWebEnv({
    NODE_ENV: "test",
    TIKTOK_CLIENT_KEY: "ck_test",
    TIKTOK_CLIENT_SECRET: "cs_test",
    TIKTOK_REDIRECT_URI: "https://auto-clip-lake.vercel.app/tiktok/callback",
  } as unknown as NodeJS.ProcessEnv);

  const unconfiguredEnv = getWebEnv({
    NODE_ENV: "test",
  } as unknown as NodeJS.ProcessEnv);

  it("returns 503 when TikTok client key/secret are missing", async () => {
    const handlers = createTikTokOAuthHandlers(unconfiguredEnv);
    const req = new NextRequest("https://auto-clip-lake.vercel.app/api/tiktok/oauth/start");
    const res = await handlers.start(req);
    expect(res.status).toBe(503);
  });

  it("redirects to TikTok authorize URL with HttpOnly PKCE cookie on start", async () => {
    const handlers = createTikTokOAuthHandlers(configuredEnv);
    const req = new NextRequest("https://auto-clip-lake.vercel.app/api/tiktok/oauth/start");
    const res = await handlers.start(req);
    expect(res.status).toBe(307);

    const location = res.headers.get("location") ?? "";
    expect(location).toContain("https://www.tiktok.com/v2/auth/authorize/");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${TIKTOK_OAUTH_COOKIE_NAME}=`);
    expect(setCookie).toMatch(/HttpOnly/i);

    const cookieVal = extractCookieValue(setCookie, TIKTOK_OAUTH_COOKIE_NAME);
    const parsed = decodeOAuthCookieValue(cookieVal);
    expect(parsed?.redirectUri).toBe(
      "https://auto-clip-lake.vercel.app/tiktok/callback",
    );
  });

  it("rejects exchange on state mismatch and succeeds with valid code + cookie", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "act_1",
          refresh_token: "rft_secret_123",
          open_id: "oid_9",
          scope: "user.info.basic,video.upload,video.publish,video.list",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const handlers = createTikTokOAuthHandlers(configuredEnv, fakeFetch);
    const cookieValue = encodeOAuthCookieValue({
      state: "expected_state",
      codeVerifier: "ver_xyz",
      redirectUri: "https://auto-clip-lake.vercel.app/tiktok/callback",
    });

    const badReq = new NextRequest(
      "https://auto-clip-lake.vercel.app/api/tiktok/oauth/exchange",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${TIKTOK_OAUTH_COOKIE_NAME}=${cookieValue}`,
        },
        body: JSON.stringify({ code: "code_1", state: "wrong_state" }),
      },
    );
    const badRes = await handlers.exchange(badReq);
    expect(badRes.status).toBe(400);

    const okReq = new NextRequest(
      "https://auto-clip-lake.vercel.app/api/tiktok/oauth/exchange",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${TIKTOK_OAUTH_COOKIE_NAME}=${cookieValue}`,
        },
        body: JSON.stringify({ code: "code_1", state: "expected_state" }),
      },
    );
    const okRes = await handlers.exchange(okReq);
    expect(okRes.status).toBe(200);
    const data = await okRes.json();
    expect(data.ok).toBe(true);
    expect(data.refreshToken).toBe("rft_secret_123");
    expect(data.openId).toBe("oid_9");
    expect(okRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("persists TikTok OAuth tokens via saveTokens callback when exchanging code", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "act_2",
          refresh_token: "rft_auto_save_999",
          open_id: "oid_77",
          scope: "user.info.basic,video.upload",
          expires_in: 86400,
          refresh_expires_in: 31536000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const saveTokensMock = vi.fn().mockResolvedValue(undefined);
    const handlers = createTikTokOAuthHandlers(configuredEnv, fakeFetch, {
      saveTokens: saveTokensMock,
    });
    const cookieValue = encodeOAuthCookieValue({
      state: "st_save",
      codeVerifier: "ver_save",
      redirectUri: "https://auto-clip-lake.vercel.app/tiktok/callback",
    });

    const req = new NextRequest(
      "https://auto-clip-lake.vercel.app/api/tiktok/oauth/exchange",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${TIKTOK_OAUTH_COOKIE_NAME}=${cookieValue}`,
        },
        body: JSON.stringify({ code: "code_save", state: "st_save" }),
      },
    );
    const res = await handlers.exchange(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.savedToSupabase).toBe(true);
    expect(saveTokensMock).toHaveBeenCalledWith(
      expect.objectContaining({
        refreshToken: "rft_auto_save_999",
        accessToken: "act_2",
        accessTokenExpiresAt: expect.any(String),
        openId: "oid_77",
        scope: "user.info.basic,video.upload",
        refreshExpiresIn: 31536000,
      }),
    );
  });
});
