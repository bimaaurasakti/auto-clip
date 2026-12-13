import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  GithubTriggerApiError,
  GithubTriggerConfigError,
  triggerDailyClipperWorkflow,
} from "@/lib/github";
import { InvalidYoutubeUrlError } from "@/lib/youtube";

function extractUpstreamMessage(details: string): string | undefined {
  const trimmed = details.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      parsed &&
      typeof parsed === "object" &&
      "message" in parsed &&
      typeof (parsed as { message: unknown }).message === "string"
    ) {
      const msg = (parsed as { message: string }).message.trim();
      return msg.length > 0 ? msg : undefined;
    }
  } catch {
    // Non-JSON upstream error body; omit raw HTML/text from client response
  }
  return undefined;
}

export interface TriggerHandlerDeps {
  env?: WebEnv;
  fetchImpl?: typeof fetch;
  triggerWorkflow?: typeof triggerDailyClipperWorkflow;
}

export function createTriggerHandler(deps?: TriggerHandlerDeps) {
  return async function handlePost(req: NextRequest): Promise<NextResponse> {
    const envCfg = deps?.env ?? getWebEnv();
    const triggerFn = deps?.triggerWorkflow ?? triggerDailyClipperWorkflow;

    let optionalYoutubeUrl: string | undefined;
    try {
      const rawBody = await req.text();
      if (rawBody.trim().length > 0) {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json(
            { error: "Payload JSON harus berupa objek." },
            { status: 400 },
          );
        }
        if ("youtubeUrl" in parsed) {
          const val = (parsed as { youtubeUrl?: unknown }).youtubeUrl;
          if (val !== undefined && val !== null) {
            if (typeof val !== "string") {
              return NextResponse.json(
                { error: "Field youtubeUrl harus berupa string." },
                { status: 400 },
              );
            }
            if (val.trim().length > 0) {
              optionalYoutubeUrl = val;
            }
          }
        }
      }
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    try {
      const result = await triggerFn({
        youtubeUrl: optionalYoutubeUrl,
        env: envCfg,
        fetchImpl: deps?.fetchImpl,
      });

      return NextResponse.json(
        {
          ok: true,
          message: result.message,
        },
        { status: 200 },
      );
    } catch (err) {
      if (err instanceof InvalidYoutubeUrlError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      if (err instanceof GithubTriggerConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      if (err instanceof GithubTriggerApiError) {
        const upstreamMessage = extractUpstreamMessage(err.details);
        return NextResponse.json(
          {
            error: err.message,
            upstreamStatus: err.status,
            ...(upstreamMessage ? { upstreamMessage } : {}),
          },
          { status: 502 },
        );
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal memicu workflow GitHub Actions.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  };
}
