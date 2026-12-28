import { NextRequest, NextResponse } from "next/server";
import { createQueueStatusHandlers } from "@/lib/handlers/queue-status";

export async function GET(req: NextRequest): Promise<NextResponse> {
  return createQueueStatusHandlers().GET(req);
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  return createQueueStatusHandlers().PATCH(req);
}
