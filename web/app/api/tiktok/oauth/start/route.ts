import { NextRequest, NextResponse } from "next/server";
import { createTikTokOAuthHandlers } from "@/lib/handlers/tiktok";

export async function GET(req: NextRequest): Promise<NextResponse> {
  return createTikTokOAuthHandlers().start(req);
}
