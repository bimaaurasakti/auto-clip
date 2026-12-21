import { NextRequest, NextResponse } from "next/server";
import { createTikTokOAuthHandlers } from "@/lib/handlers/tiktok";

export async function POST(req: NextRequest): Promise<NextResponse> {
  return createTikTokOAuthHandlers().exchange(req);
}
