import { NextRequest, NextResponse } from "next/server";
import {
  createClipActionHandlers,
  type ClipRouteContext,
} from "@/lib/handlers/clip-actions";

export async function POST(
  req: NextRequest,
  context: ClipRouteContext,
): Promise<NextResponse> {
  return createClipActionHandlers().approve(req, context);
}
