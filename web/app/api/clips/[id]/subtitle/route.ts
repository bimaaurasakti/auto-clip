import { NextRequest } from "next/server";
import {
  createClipActionHandlers,
  type ClipRouteContext,
} from "@/lib/handlers/clip-actions";

const { subtitle } = createClipActionHandlers();

export async function POST(req: NextRequest, context: ClipRouteContext) {
  return subtitle(req, context);
}
