import { NextRequest, NextResponse } from "next/server";
import { createTriggerHandler } from "@/lib/handlers/trigger";

export async function POST(req: NextRequest): Promise<NextResponse> {
  return createTriggerHandler()(req);
}
