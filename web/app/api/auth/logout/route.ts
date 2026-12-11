import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/lib/auth";
import { getWebEnv } from "@/lib/env";

export async function POST(_req: NextRequest): Promise<NextResponse> {
  const { isProduction } = getWebEnv();
  const response = NextResponse.json({ ok: true }, { status: 200 });
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    secure: isProduction,
  });
  return response;
}
