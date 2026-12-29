import { NextRequest, NextResponse } from "next/server";
import { getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository, NotFoundError } from "@/lib/supabase";
import type { SubtitleCorrectionScope } from "@/lib/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const env = getWebEnv();
  if (!env.hasSupabase) {
    return NextResponse.json(
      { error: "Supabase belum dikonfigurasi." },
      { status: 503 },
    );
  }

  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "ID aturan wajib diisi." }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Payload JSON tidak valid." }, { status: 400 });
  }

  const patch: {
    correct_text?: string;
    is_active?: boolean;
    auto_apply_rule?: boolean;
    scope?: SubtitleCorrectionScope;
    channel_id?: string | null;
  } = {};

  if (typeof body.correct_text === "string" && body.correct_text.trim()) {
    patch.correct_text = body.correct_text.trim();
  }
  if (typeof body.is_active === "boolean") {
    patch.is_active = body.is_active;
  }
  if (typeof body.auto_apply_rule === "boolean") {
    patch.auto_apply_rule = body.auto_apply_rule;
  }
  if (body.scope === "GLOBAL" || body.scope === "CHANNEL") {
    patch.scope = body.scope;
    patch.channel_id =
      body.scope === "CHANNEL" && typeof body.channel_id === "string"
        ? body.channel_id.trim() || null
        : null;
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json(
      { error: "Tidak ada perubahan yang diberikan." },
      { status: 400 },
    );
  }

  try {
    const repo = createSupabaseWebRepository(env);
    const updated = await repo.updateSubtitleCorrection(id.trim(), patch);
    return NextResponse.json({ item: updated }, { status: 200 });
  } catch (err) {
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const message =
      err instanceof Error ? err.message : "Gagal memperbarui aturan subtitle.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const env = getWebEnv();
  if (!env.hasSupabase) {
    return NextResponse.json(
      { error: "Supabase belum dikonfigurasi." },
      { status: 503 },
    );
  }

  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "ID aturan wajib diisi." }, { status: 400 });
  }

  try {
    const repo = createSupabaseWebRepository(env);
    await repo.deleteSubtitleCorrection(id.trim());
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Gagal menghapus aturan subtitle.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
