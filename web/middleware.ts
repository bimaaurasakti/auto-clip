import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { type WebEnv, getWebEnv } from "@/lib/env";

const TIKTOK_VERIFICATION_FILE_RE = /^\/tiktok[A-Za-z0-9_-]+\.txt$/;

function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/terms" ||
    pathname === "/privacy" ||
    pathname === "/tiktok/callback" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/cron/daily-clip" ||
    pathname.startsWith("/api/tiktok/media/") ||
    pathname === "/favicon.ico" ||
    pathname === "/app-icon.jpg" ||
    pathname === "/icon.jpg" ||
    pathname === "/_next" ||
    pathname.startsWith("/_next/") ||
    TIKTOK_VERIFICATION_FILE_RE.test(pathname)
  );
}

function redirectToLogin(req: NextRequest, pathname: string): NextResponse {
  const loginUrl = new URL(
    `/login?next=${encodeURIComponent(pathname)}`,
    req.url,
  );
  return NextResponse.redirect(loginUrl, 307);
}

export async function handleAuthMiddleware(
  req: NextRequest,
  cfg: WebEnv = getWebEnv(),
): Promise<NextResponse> {
  const { pathname } = req.nextUrl;

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");

  if (!cfg.hasAuth || !cfg.sessionSecret) {
    if (isApiRoute) {
      return NextResponse.json(
        {
          error:
            "Server auth belum dikonfigurasi (ADMIN_PASSWORD / SESSION_SECRET).",
        },
        { status: 503 },
      );
    }
    return redirectToLogin(req, pathname);
  }

  const sessionToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(
    sessionToken,
    cfg.sessionSecret,
  );

  if (!isAuthenticated) {
    if (isApiRoute) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return redirectToLogin(req, pathname);
  }

  return NextResponse.next();
}

export async function middleware(req: NextRequest): Promise<NextResponse> {
  return handleAuthMiddleware(req);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
