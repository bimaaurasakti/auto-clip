import Link from "next/link";
import { PlayCircle, WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { ClipCard } from "@/components/ClipCard";
import { RefreshClipsButton } from "@/components/RefreshClipsButton";
import { SetupNotice } from "@/components/SetupNotice";
import { getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository } from "@/lib/supabase";
import type { ClipItem, ClipValidationStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const REVIEW_VISIBLE_STATUSES: readonly ClipValidationStatus[] = [
  "PENDING_REVIEW",
  "PUBLISHING",
  "PARTIAL_FAILED",
];

export default async function ReviewPage() {
  const env = getWebEnv();

  let clips: ClipItem[] = [];
  let loadError: string | null = null;

  if (env.hasSupabase) {
    try {
      const repo = createSupabaseWebRepository(env);
      clips = await repo.listClips(REVIEW_VISIBLE_STATUSES);
    } catch (err) {
      loadError =
        err instanceof Error
          ? err.message
          : "Gagal memuat daftar klip untuk direview.";
    }
  }

  const pendingCount = clips.filter(
    (c) => c.validation_status === "PENDING_REVIEW",
  ).length;
  const publishingCount = clips.filter(
    (c) => c.validation_status === "PUBLISHING",
  ).length;
  const partialFailedCount = clips.filter(
    (c) => c.validation_status === "PARTIAL_FAILED",
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            Review &amp; Publikasi Klip
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Sunting copywriting per platform, pilih target publikasi, lalu
            terbitkan secara paralel melalui GitHub Actions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-xs font-medium text-amber-300">
            <span>{pendingCount} perlu review</span>
          </span>

          {publishingCount > 0 && (
            <span className="inline-flex items-center gap-2 rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2 font-mono text-xs font-medium text-sky-300">
              <span>{publishingCount} menerbitkan</span>
            </span>
          )}

          {partialFailedCount > 0 && (
            <span className="inline-flex items-center gap-2 rounded-lg border border-orange-500/35 bg-orange-500/10 px-3 py-2 font-mono text-xs font-medium text-orange-300">
              <span>{partialFailedCount} sebagian gagal</span>
            </span>
          )}

          <RefreshClipsButton />
        </div>
      </div>

      <SetupNotice
        hasSupabase={env.hasSupabase}
        hasGithub={env.hasGithub}
      />

      {loadError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
        >
          <WarningCircle
            size={18}
            weight="bold"
            className="mt-0.5 shrink-0 text-rose-400"
            aria-hidden="true"
          />
          <span>{loadError}</span>
        </div>
      )}

      {!loadError && clips.length === 0 ? (
        <section className="rounded-2xl border border-zinc-800 bg-[#121215] px-6 py-14 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-400">
            <PlayCircle size={24} aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-100">
            Belum ada klip yang menunggu review
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-zinc-400">
            Tambahkan URL YouTube di halaman Antrean atau jalankan worker
            untuk menghasilkan klip baru.
          </p>
          <div className="mt-5">
            <Link
              href="/"
              className="inline-flex min-h-11 items-center rounded-lg border border-zinc-700 bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-950 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Ke Halaman Antrean
            </Link>
          </div>
        </section>
      ) : (
        <section
          aria-label="Daftar klip menunggu review dan publikasi"
          className="grid grid-cols-1 gap-6 lg:grid-cols-2 xl:grid-cols-3"
        >
          {clips.map((clip) => (
            <ClipCard key={clip.id} clip={clip} mode="review" />
          ))}
        </section>
      )}
    </div>
  );
}
