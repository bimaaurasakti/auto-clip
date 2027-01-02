import { NextRequest, NextResponse } from "next/server";
import { createTikTokDirectPostHandlers } from "@/lib/handlers/tiktok-direct-post";

export async function GET(req: NextRequest): Promise<NextResponse> {
  return createTikTokDirectPostHandlers().creatorInfo(req);
}
