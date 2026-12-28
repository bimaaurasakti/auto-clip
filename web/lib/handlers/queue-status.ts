import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import { createSupabaseWebRepository, type WebRepository } from "@/lib/supabase";

export interface QueueStatusHandlersDeps {
  repo?: WebRepository;
  env?: WebEnv;
}

const SUPABASE_UNCONFIGURED_RESPONSE = () =>
  NextResponse.json(
    { error: "Supabase belum dikonfigurasi." },
    { status: 503 },
  );

export function createQueueStatusHandlers(deps?: QueueStatusHandlersDeps) {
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

  async function handleGet(_req?: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    try {
      const state = await repo.getQueuePauseState();
      return NextResponse.json(state, { status: 200 });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Gagal membaca status pause antrean.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handlePatch(req: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    let paused: boolean | null = null;
    try {
      const body: unknown = await req.json();
      if (
        body &&
        typeof body === "object" &&
        "paused" in body &&
        typeof (body as { paused: unknown }).paused === "boolean"
      ) {
        paused = (body as { paused: boolean }).paused;
      }
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    if (paused === null) {
      return NextResponse.json(
        { error: "Field paused wajib berupa boolean." },
        { status: 400 },
      );
    }

    try {
      const state = await repo.setQueuePaused(paused);
      return NextResponse.json({ ok: true, ...state }, { status: 200 });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Gagal memperbarui status pause antrean.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  return {
    GET: handleGet,
    PATCH: handlePatch,
  };
}
