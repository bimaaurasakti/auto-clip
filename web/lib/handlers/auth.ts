import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifyAdminPassword,
} from "@/lib/auth";
import { getWebEnv } from "@/lib/env";

export interface LoginHandlerDeps {
  adminPassword?: string | null;
  sessionSecret?: string | null;
  isProduction?: boolean;
}

export function createLoginHandler(deps?: LoginHandlerDeps) {
  return async function handleLogin(req: NextRequest): Promise<NextResponse> {
    const envCfg = getWebEnv();
    const adminPassword =
      deps && "adminPassword" in deps
        ? (deps.adminPassword ?? null)
        : envCfg.adminPassword;
    const sessionSecret =
      deps && "sessionSecret" in deps
        ? (deps.sessionSecret ?? null)
        : envCfg.sessionSecret;
    const isProduction =
      deps && "isProduction" in deps
        ? Boolean(deps.isProduction)
        : envCfg.isProduction;

    if (!adminPassword || !sessionSecret) {
      return NextResponse.json(
        {
          error:
            "Server auth belum dikonfigurasi (ADMIN_PASSWORD / SESSION_SECRET).",
        },
        { status: 503 },
      );
    }

    let passwordInput = "";
    try {
      const body: unknown = await req.json();
      if (
        body &&
        typeof body === "object" &&
        "password" in body &&
        typeof (body as { password: unknown }).password === "string"
      ) {
        passwordInput = (body as { password: string }).password;
      }
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    if (!verifyAdminPassword(passwordInput, adminPassword)) {
      return NextResponse.json(
        { error: "Password admin tidak valid." },
        { status: 401 },
      );
    }

    const token = await createSessionToken(sessionSecret);
    const maxAgeSeconds = Math.floor(DEFAULT_SESSION_TTL_MS / 1000);
    const response = NextResponse.json({ ok: true }, { status: 200 });
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: maxAgeSeconds,
      secure: isProduction,
    });
    return response;
  };
}
