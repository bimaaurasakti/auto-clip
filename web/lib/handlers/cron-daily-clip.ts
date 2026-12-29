import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  GithubTriggerApiError,
  GithubTriggerConfigError,
  triggerDailyClipperWorkflow,
} from "@/lib/github";
import {
  createSupabaseWebRepository,
  type WebRepository,
} from "@/lib/supabase";

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export function getStartOfTodayWibUtc(now: Date = new Date()): Date {
  const wibNow = new Date(now.getTime() + WIB_OFFSET_MS);
  const startWibAsUtcMs = Date.UTC(
    wibNow.getUTCFullYear(),
    wibNow.getUTCMonth(),
    wibNow.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  return new Date(startWibAsUtcMs - WIB_OFFSET_MS);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  if (bytesA.length !== bytesB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export interface CronDailyClipDeps {
  env?: WebEnv;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  getRepo?: (env: WebEnv) => Pick<WebRepository, "getQueuePauseState"> & {
    hasProcessedQueueSince(isoTimestamp: string): Promise<boolean>;
  };
  triggerWorkflow?: typeof triggerDailyClipperWorkflow;
}

export function createCronDailyClipHandler(deps?: CronDailyClipDeps) {
  return async function handlePost(req: NextRequest): Promise<NextResponse> {
    const envCfg = deps?.env ?? getWebEnv();
    const expectedSecret = envCfg.cronSecret;

    if (!expectedSecret) {
      return NextResponse.json(
        { error: "CRON_SECRET belum dikonfigurasi pada server." },
        { status: 503 },
      );
    }

    const token = extractBearerToken(req.headers.get("authorization"));
    if (!token || !timingSafeEqualStr(token, expectedSecret)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const nowFn = deps?.now ?? (() => new Date());
    const startOfTodayUtcIso = getStartOfTodayWibUtc(nowFn()).toISOString();

    if (deps?.getRepo || envCfg.hasSupabase) {
      try {
        const repo = deps?.getRepo
          ? deps.getRepo(envCfg)
          : createSupabaseWebRepository(envCfg);

        const pauseState = await repo.getQueuePauseState();
        if (pauseState.isPaused) {
          return NextResponse.json(
            {
              ok: true,
              triggered: false,
              skipped: true,
              reason: "paused",
              message: "Auto-clipping queue sedang dijeda.",
            },
            { status: 200 },
          );
        }

        const alreadyProcessed =
          await repo.hasProcessedQueueSince(startOfTodayUtcIso);
        if (alreadyProcessed) {
          return NextResponse.json(
            {
              ok: true,
              triggered: false,
              skipped: true,
              reason: "already_processed_today",
              message:
                "Sudah ada video yang diproses hari ini (WIB); trigger dilewati.",
            },
            { status: 200 },
          );
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return NextResponse.json(
          { error: `Gagal memeriksa status antrean di Supabase: ${detail}` },
          { status: 502 },
        );
      }
    }

    const triggerFn = deps?.triggerWorkflow ?? triggerDailyClipperWorkflow;
    try {
      const result = await triggerFn({
        source: "cron",
        env: envCfg,
        fetchImpl: deps?.fetchImpl,
      });

      return NextResponse.json(
        {
          ok: true,
          triggered: true,
          skipped: false,
          message: result.message,
        },
        { status: 200 },
      );
    } catch (err) {
      if (err instanceof GithubTriggerConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      if (err instanceof GithubTriggerApiError) {
        return NextResponse.json(
          {
            error: err.message,
            upstreamStatus: err.status,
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
