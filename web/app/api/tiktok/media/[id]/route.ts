import { NextRequest, NextResponse } from "next/server";
import {
  createTikTokDirectPostHandlers,
  type MediaRouteContext,
} from "@/lib/handlers/tiktok-direct-post";

export async function GET(
  req: NextRequest,
  context: MediaRouteContext,
): Promise<NextResponse> {
  return createTikTokDirectPostHandlers().mediaProxy(req, context);
}

export async function HEAD(
  req: NextRequest,
  context: MediaRouteContext,
): Promise<NextResponse> {
  return createTikTokDirectPostHandlers().mediaProxy(req, context);
}
