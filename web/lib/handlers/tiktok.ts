import { NextRequest, NextResponse } from "next/server";
import { type WebEnv, getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository } from "@/lib/supabase";
import {
  TIKTOK_OAUTH_COOKIE_MAX_AGE_SEC,
  TIKTOK_OAUTH_COOKIE_NAME,
  buildTikTokAuthorizeUrl,
  decodeOAuthCookieValue,
  encodeOAuthCookieValue,
  exchangeTikTokAuthCode,
  generatePkcePair,
  generateRandomToken,
} from "@/lib/tiktok";

export function resolveTikTokRedirectUri(req: NextRequest, cfg: WebEnv): string {
  if (cfg.tiktokRedirectUri) {
    return cfg.tiktokRedirectUri;
  }
  const origin = new URL(req.url).origin;
  return `${origin}/tiktok/callback`;
}

export interface TikTokOAuthTokenSaveInput {
  refreshToken: string;
  accessToken?: string | null;
  accessTokenExpiresAt?: string | null;
  openId?: string | null;
  scope?: string | null;
  refreshExpiresIn?: number | null;
}

export interface TikTokOAuthHandlerDeps {
  saveTokens?: (input: TikTokOAuthTokenSaveInput) => Promise<void>;
}

export function createTikTokOAuthHandlers(
  cfg: WebEnv = getWebEnv(),
  fetchFn: typeof fetch = fetch,
  deps?: TikTokOAuthHandlerDeps,
) {
  async function start(req: NextRequest): Promise<NextResponse> {
    if (!cfg.hasTiktokOauthApp || !cfg.tiktokClientKey || !cfg.tiktokClientSecret) {
      return NextResponse.json(
        {
          error:
            "TIKTOK_CLIENT_KEY atau TIKTOK_CLIENT_SECRET belum dikonfigurasi di server.",
        },
        { status: 503 },
      );
    }

    const redirectUri = resolveTikTokRedirectUri(req, cfg);
    const state = generateRandomToken(24);
    const { codeVerifier, codeChallenge } = await generatePkcePair();

    const authorizeUrl = buildTikTokAuthorizeUrl({
      clientKey: cfg.tiktokClientKey,
      redirectUri,
      scopes: cfg.tiktokScopes,
      state,
      codeChallenge,
    });

    const res = NextResponse.redirect(authorizeUrl, 307);
    res.cookies.set(
      TIKTOK_OAUTH_COOKIE_NAME,
      encodeOAuthCookieValue({ state, codeVerifier, redirectUri }),
      {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: TIKTOK_OAUTH_COOKIE_MAX_AGE_SEC,
        secure: cfg.isProduction,
      },
    );
    return res;
  }

  async function exchange(req: NextRequest): Promise<NextResponse> {
    if (!cfg.hasTiktokOauthApp || !cfg.tiktokClientKey || !cfg.tiktokClientSecret) {
      return NextResponse.json(
        {
          error:
            "TIKTOK_CLIENT_KEY atau TIKTOK_CLIENT_SECRET belum dikonfigurasi di server.",
        },
        { status: 503 },
      );
    }

    let body: { code?: unknown; state?: unknown };
    try {
      body = (await req.json()) as { code?: unknown; state?: unknown };
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    const code = typeof body.code === "string" ? body.code.trim() : "";
    const state = typeof body.state === "string" ? body.state.trim() : "";

    if (!code) {
      return NextResponse.json(
        { error: "Authorization code wajib diisi." },
        { status: 400 },
      );
    }

    const oauthCookie = decodeOAuthCookieValue(
      req.cookies.get(TIKTOK_OAUTH_COOKIE_NAME)?.value,
    );
    if (!oauthCookie) {
      return NextResponse.json(
        {
          error:
            "Sesi OAuth TikTok tidak ditemukan atau sudah kedaluwarsa. Mulai ulang dari /settings/tiktok.",
        },
        { status: 400 },
      );
    }

    if (!state || state !== oauthCookie.state) {
      return NextResponse.json(
        { error: "State OAuth tidak cocok (kemungkinan CSRF atau sesi lama)." },
        { status: 400 },
      );
    }

    try {
      const tokens = await exchangeTikTokAuthCode(
        {
          clientKey: cfg.tiktokClientKey,
          clientSecret: cfg.tiktokClientSecret,
          code,
          redirectUri: oauthCookie.redirectUri,
          codeVerifier: oauthCookie.codeVerifier,
        },
        fetchFn,
      );

      let savedToSupabase = false;
      if (tokens.refresh_token) {
        const accessTokenExpiresAt =
          tokens.access_token && typeof tokens.expires_in === "number"
            ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
            : null;
        const saveInput: TikTokOAuthTokenSaveInput = {
          refreshToken: tokens.refresh_token,
          ...(tokens.access_token ? { accessToken: tokens.access_token } : {}),
          ...(accessTokenExpiresAt ? { accessTokenExpiresAt } : {}),
          openId: tokens.open_id ?? null,
          scope: tokens.scope ?? cfg.tiktokScopes,
          refreshExpiresIn: tokens.refresh_expires_in ?? null,
        };
        if (deps?.saveTokens) {
          await deps.saveTokens(saveInput);
          savedToSupabase = true;
        } else if (cfg.hasSupabase) {
          try {
            const repo = createSupabaseWebRepository(cfg);
            if (typeof repo.saveTikTokOAuthTokens === "function") {
              await repo.saveTikTokOAuthTokens(saveInput);
              savedToSupabase = true;
            }
          } catch {
            // Best-effort: still return token payload if Supabase persistence fails
          }
        }
      }

      const res = NextResponse.json({
        ok: true,
        openId: tokens.open_id ?? null,
        scope: tokens.scope ?? cfg.tiktokScopes,
        expiresIn: tokens.expires_in ?? null,
        refreshExpiresIn: tokens.refresh_expires_in ?? null,
        refreshToken: tokens.refresh_token,
        savedToSupabase,
      });

      res.cookies.set(TIKTOK_OAUTH_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
        secure: cfg.isProduction,
      });

      return res;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Gagal menukar authorization code dengan TikTok.";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  return { start, exchange };
}
