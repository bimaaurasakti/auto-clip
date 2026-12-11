import { NextRequest, NextResponse } from "next/server";
import { createLoginHandler } from "@/lib/handlers/auth";

export async function POST(req: NextRequest): Promise<NextResponse> {
  return createLoginHandler()(req);
}
