import { NextRequest, NextResponse } from "next/server";
import { createClipsHandlers } from "@/lib/handlers/clips";

export async function GET(req: NextRequest): Promise<NextResponse> {
  return createClipsHandlers().GET(req);
}
