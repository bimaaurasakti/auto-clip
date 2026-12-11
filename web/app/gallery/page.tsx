import { FilmStrip, WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { ClipCard } from "@/components/ClipCard";
import {
  GalleryFilterBar,
  type GalleryStatusFilter,
} from "@/components/GalleryFilterBar";
import { SetupNotice } from "@/components/SetupNotice";
import { getWebEnv } from "@/lib/env";
import { createSupabaseWebRepository } from "@/lib/supabase";
import {
  CLIP_VALIDATION_STATUSES,
  type ClipItem,
  type ClipValidationStatus,
} from "@/lib/types";

export const dynamic = "force-dynamic";

function resolveStatusFilter(rawStatus?: string): GalleryStatusFilter {
  if (
    rawStatus &&
    (CLIP_VALIDATION_STATUSES as readonly string[]).includes(rawStatus)
  ) {
    return rawStatus as ClipValidationStatus;
  }
  return "ALL";
}

export default async function GalleryPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const params = await searchParams;
  const activeStatus = resolveStatusFilter(params.status);
  const env = getWebEnv();

  let clips: ClipItem[] = [];
  let loadError: string | null = null;

  if (env.hasSupabase) {
    try {
      const repo = createSupabaseWebRepository(env);
      clips = await repo.listClips(
        activeStatus === "ALL" ? undefined : activeStatus,
      );
    } catch (err) {
      loadError =
        err instanceof Error
          ? err.message
          : "Gagal memuat galeri klip dari Supabase.";
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            Galeri Klip
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Arsip seluruh klip vertikal yang telah diproduksi beserta status
            kurasi dan publikasinya.
          </p>
        </div>

        <span className="inline-flex w-fit items-center gap-2 rounded-lg border border-zinc-800 bg-[#121215] px-3 py-1.5 font-mono text-xs text-zinc-300">
          <span>{clips.length} klip ditampilkan</span>
        </span>
      </div>

      <SetupNotice hasSupabase={env.hasSupabase} />

      <GalleryFilterBar activeStatus={activeStatus} />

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
            <FilmStrip size={24} aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-100">
            Tidak ada klip pada filter ini
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-zinc-400">
            Pilih filter status lain atau tunggu worker menyelesaikan pemrosesan
            video dari antrean.
          </p>
        </section>
      ) : clips.length > 0 ? (
        <section
          aria-label="Daftar galeri klip"
          className="grid grid-cols-1 gap-6 lg:grid-cols-2 xl:grid-cols-3"
        >
          {clips.map((clip) => (
            <ClipCard key={clip.id} clip={clip} mode="gallery" />
          ))}
        </section>
      ) : null}
    </div>
  );
}
