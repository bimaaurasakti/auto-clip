import { NextRequest, NextResponse } from "next/server";
import { createQueueHandlers } from "@/lib/handlers/queue";

export async function GET(req: NextRequest): Promise<NextResponse> {
  return createQueueHandlers().GET(req);
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return createQueueHandlers().POST(req);
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  return createQueueHandlers().PATCH(req);
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  return createQueueHandlers().DELETE(req);
}
