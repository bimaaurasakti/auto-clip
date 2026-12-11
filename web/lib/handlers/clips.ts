import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  createSupabaseWebRepository,
  type WebRepository,
} from "@/lib/supabase";
import {
  CLIP_VALIDATION_STATUSES,
  type ClipValidationStatus,
} from "@/lib/types";

export interface ClipsHandlersDeps {
  repo?: WebRepository;
  env?: WebEnv;
}

function isValidClipValidationStatus(
  value: string,
): value is ClipValidationStatus {
  return (CLIP_VALIDATION_STATUSES as readonly string[]).includes(value);
}

export function createClipsHandlers(deps?: ClipsHandlersDeps) {
  function resolveRepository(): WebRepository | null {
    if (deps?.repo) {
      return deps.repo;
    }
    const envCfg = deps?.env ?? getWebEnv();
    if (!envCfg.hasSupabase) {
      return null;
    }
    return createSupabaseWebRepository(envCfg);
  }

  async function handleGet(req: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase belum dikonfigurasi." },
        { status: 503 },
      );
    }

    const url = new URL(req.url);
    const rawStatus = url.searchParams.get("status");
    let statusFilter: ClipValidationStatus | undefined;

    if (rawStatus !== null) {
      if (!isValidClipValidationStatus(rawStatus)) {
        return NextResponse.json(
          {
            error: `Filter status klip tidak valid: ${rawStatus}. Gunakan salah satu dari ${CLIP_VALIDATION_STATUSES.join(", ")}.`,
          },
          { status: 400 },
        );
      }
      statusFilter = rawStatus;
    }

    try {
      const items = await repo.listClips(statusFilter);
      return NextResponse.json({ items }, { status: 200 });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Gagal memuat daftar klip.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  return {
    GET: handleGet,
  };
}
