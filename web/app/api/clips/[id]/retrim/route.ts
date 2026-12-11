import { NextRequest } from "next/server";
import {
  createClipActionHandlers,
  type ClipRouteContext,
} from "@/lib/handlers/clip-actions";

const { retrim } = createClipActionHandlers();

export async function POST(req: NextRequest, context: ClipRouteContext) {
  return retrim(req, context);
}
