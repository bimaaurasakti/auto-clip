import { NextRequest, NextResponse } from "next/server";
import { createTikTokDirectPostHandlers } from "@/lib/handlers/tiktok-direct-post";

export async function POST(req: NextRequest): Promise<NextResponse> {
  return createTikTokDirectPostHandlers().publishStatus(req);
}
