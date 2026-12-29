import { NextRequest, NextResponse } from "next/server";
import { getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository } from "@/lib/supabase";
import type { SubtitleCorrectionScope } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const env = getWebEnv();
  if (!env.hasSupabase) {
    return NextResponse.json(
      { error: "Supabase belum dikonfigurasi." },
      { status: 503 },
    );
  }

  try {
    const repo = createSupabaseWebRepository(env);
    const scopeParam = req.nextUrl.searchParams.get("scope")?.toUpperCase();
    const scope: SubtitleCorrectionScope | undefined =
      scopeParam === "GLOBAL" || scopeParam === "CHANNEL" ? scopeParam : undefined;

    const [rules, logs, stats] = await Promise.all([
      repo.listSubtitleCorrections(scope ? { scope } : undefined),
      repo.listSubtitleEditLogs(25),
      repo.getSubtitleLearningStats(),
    ]);

    return NextResponse.json({ rules, logs, stats }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gagal memuat data pembelajaran subtitle.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const env = getWebEnv();
  if (!env.hasSupabase) {
    return NextResponse.json(
      { error: "Supabase belum dikonfigurasi." },
      { status: 503 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Payload JSON tidak valid." }, { status: 400 });
  }

  const wrongText = typeof body.wrong_text === "string" ? body.wrong_text.trim() : "";
  const correctText = typeof body.correct_text === "string" ? body.correct_text.trim() : "";
  const rawScope = typeof body.scope === "string" ? body.scope.trim().toUpperCase() : "GLOBAL";
  const scope: SubtitleCorrectionScope = rawScope === "CHANNEL" ? "CHANNEL" : "GLOBAL";
  const channelId =
    scope === "CHANNEL" && typeof body.channel_id === "string" && body.channel_id.trim()
      ? body.channel_id.trim()
      : null;

  if (!wrongText || !correctText) {
    return NextResponse.json(
      { error: "Kolom kata salah dan kata benar wajib diisi." },
      { status: 400 },
    );
  }
  if (scope === "CHANNEL" && !channelId) {
    return NextResponse.json(
      { error: "Channel ID wajib diisi untuk cakupan CHANNEL." },
      { status: 400 },
    );
  }

  try {
    const repo = createSupabaseWebRepository(env);
    const created = await repo.createSubtitleCorrection({
      scope,
      channel_id: channelId,
      wrong_text: wrongText,
      correct_text: correctText,
      auto_apply_rule: Boolean(body.auto_apply_rule ?? true),
    });
    return NextResponse.json({ item: created }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gagal menyimpan aturan subtitle baru.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
