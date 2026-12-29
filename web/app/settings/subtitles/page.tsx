import { WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { SetupNotice } from "@/components/SetupNotice";
import { SubtitleLearningClient } from "@/components/SubtitleLearningClient";
import { getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository } from "@/lib/supabase";
import type {
  SubtitleCorrectionItem,
  SubtitleEditLogItem,
  SubtitleLearningStats,
} from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function SubtitleSettingsPage() {
  const env = getWebEnv();
  let rules: SubtitleCorrectionItem[] = [];
  let logs: SubtitleEditLogItem[] = [];
  let stats: SubtitleLearningStats = {
    totalRules: 0,
    activeRules: 0,
    autoApplyRules: 0,
    totalEditLogs: 0,
    avgEditsPerClip: 0,
  };
  let loadError: string | null = null;

  if (env.hasSupabase) {
    try {
      const repo = createSupabaseWebRepository(env);
      [rules, logs, stats] = await Promise.all([
        repo.listSubtitleCorrections(),
        repo.listSubtitleEditLogs(25),
        repo.getSubtitleLearningStats(),
      ]);
    } catch (err) {
      loadError =
        err instanceof Error
          ? err.message
          : "Gagal memuat kamus pembelajaran subtitle. Pastikan migrasi 0007_subtitle_learning.sql sudah dijalankan di Supabase.";
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
          Pembelajaran Subtitle AI
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Setiap koreksi subtitle di halaman Review Klip otomatis memperkaya
          hotword Whisper, kamus ganti-pasti (&ge; 2x), dan contoh few-shot Gemini.
        </p>
      </div>

      <SetupNotice hasSupabase={env.hasSupabase} hasGithub={env.hasGithub} />

      {loadError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          <WarningCircle
            size={18}
            weight="bold"
            className="mt-0.5 shrink-0 text-amber-400"
            aria-hidden="true"
          />
          <span>{loadError}</span>
        </div>
      )}

      <SubtitleLearningClient
        initialRules={rules}
        initialLogs={logs}
        initialStats={stats}
      />
    </div>
  );
}
