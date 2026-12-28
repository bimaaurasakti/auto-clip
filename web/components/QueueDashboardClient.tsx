"use client";

import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowSquareOut,
  ArrowsClockwise,
  ArrowUp,
  CheckCircle,
  Clock,
  Lightning,
  Pause,
  Play,
  Plus,
  SpinnerGap,
  Trash,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { SetupNotice } from "@/components/SetupNotice";
import { StatusBadge } from "@/components/StatusBadge";
import {
  formatCountdownDuration,
  formatRelativeOrDate,
  getNextDailyClipRun,
} from "@/lib/format";
import type {
  QueuePauseState,
  QueueSummary,
  VideoQueueItem,
} from "@/lib/types";

interface QueueDashboardClientProps {
  initialItems: VideoQueueItem[];
  initialSummary: QueueSummary;
  initialPauseState?: QueuePauseState;
  hasSupabase: boolean;
  hasGithub: boolean;
  initialError?: string | null;
}

interface FeedbackBanner {
  type: "success" | "error";
  message: string;
}

function isReorderable(item: VideoQueueItem): boolean {
  return item.status === "QUEUED" || item.status === "RETRY_TOMORROW";
}

function isActiveOrderItem(item: VideoQueueItem): boolean {
  return (
    item.status === "PROCESSING" ||
    item.status === "QUEUED" ||
    item.status === "RETRY_TOMORROW"
  );
}

export function QueueDashboardClient({
  initialItems,
  initialSummary,
  initialPauseState = { isPaused: false, updatedAt: null },
  hasSupabase,
  hasGithub,
  initialError = null,
}: QueueDashboardClientProps) {
  const router = useRouter();
  const [items, setItems] = useState<VideoQueueItem[]>(initialItems);
  const [summary, setSummary] = useState<QueueSummary>(initialSummary);
  const [isPaused, setIsPaused] = useState<boolean>(initialPauseState.isPaused);
  const [isTogglingPause, setIsTogglingPause] = useState(false);
  const [countdownText, setCountdownText] = useState<string>("--:--:--");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTriggering, setIsTriggering] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(
    initialError ? { type: "error", message: initialError } : null,
  );

  const hasPendingWork = summary.queuedCount > 0 || summary.processingCount > 0;

  useEffect(() => {
    const updateCountdown = () => {
      const now = new Date();
      const target = getNextDailyClipRun(now);
      setCountdownText(formatCountdownDuration(target.getTime(), now.getTime()));
    };

    updateCountdown();
    const timerId = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timerId);
  }, []);

  const reorderableIds = useMemo(
    () => items.filter(isReorderable).map((item) => item.id),
    [items],
  );

  const activeOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    let order = 1;
    for (const item of items) {
      if (isActiveOrderItem(item)) {
        map.set(item.id, order);
        order += 1;
      }
    }
    return map;
  }, [items]);

  async function refreshQueue(showError = true) {
    if (!hasSupabase) {
      return;
    }
    setIsRefreshing(true);
    try {
      const [res, statusRes] = await Promise.all([
        fetch("/api/queue", { cache: "no-store" }),
        fetch("/api/queue/status", { cache: "no-store" }).catch(() => null),
      ]);
      const data = (await res.json()) as {
        items?: VideoQueueItem[];
        summary?: QueueSummary;
        error?: string;
      };
      if (!res.ok) {
        if (showError) {
          setFeedback({
            type: "error",
            message: data.error ?? "Gagal memuat ulang antrean.",
          });
        }
        return;
      }
      if (data.items && data.summary) {
        setItems(data.items);
        setSummary(data.summary);
      }
      if (statusRes && statusRes.ok) {
        const statusData = (await statusRes.json()) as { isPaused?: boolean };
        if (typeof statusData.isPaused === "boolean") {
          setIsPaused(statusData.isPaused);
        }
      }
      router.refresh();
    } catch {
      if (showError) {
        setFeedback({
          type: "error",
          message: "Terjadi kesalahan jaringan saat memuat antrean.",
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  }

  async function handleEnqueue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!youtubeUrl.trim() || isSubmitting || !hasSupabase) {
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ youtubeUrl: youtubeUrl.trim() }),
      });
      const data = (await res.json()) as {
        item?: VideoQueueItem;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({
          type: "error",
          message:
            res.status === 409
              ? (data.error ?? "Video sudah ada di dalam antrean.")
              : (data.error ?? "Gagal menambahkan video ke antrean."),
        });
        return;
      }

      setYoutubeUrl("");
      setFeedback({
        type: "success",
        message: data.item?.title
          ? `Video "${data.item.title}" berhasil ditambahkan ke antrean.`
          : "Video berhasil ditambahkan ke antrean FIFO.",
      });
      await refreshQueue(false);
    } catch {
      setFeedback({
        type: "error",
        message: "Gagal menghubungi server saat menambahkan video.",
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleTogglePause() {
    if (!hasSupabase || isTogglingPause) {
      return;
    }

    const nextPaused = !isPaused;
    setIsTogglingPause(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/queue/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: nextPaused }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        isPaused?: boolean;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({
          type: "error",
          message:
            data.error ?? "Gagal memperbarui status jeda auto-clipping.",
        });
        return;
      }

      const resolvedPaused =
        typeof data.isPaused === "boolean" ? data.isPaused : nextPaused;
      setIsPaused(resolvedPaused);
      setFeedback({
        type: "success",
        message: resolvedPaused
          ? "Antrean dijeda. Auto-clipping harian (07:00 WIB) tidak akan berjalan sampai dilanjutkan."
          : "Antrean dilanjutkan. Auto-clipping harian akan berjalan sesuai jadwal 07:00 WIB.",
      });
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Gagal menghubungi server saat mengubah status antrean.",
      });
    } finally {
      setIsTogglingPause(false);
    }
  }

  async function handleTriggerNow() {
    if (!hasGithub || isTriggering) {
      return;
    }

    setIsTriggering(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({
          type: "error",
          message: data.error ?? "Gagal memicu workflow GitHub Actions.",
        });
        return;
      }

      setFeedback({
        type: "success",
        message:
          data.message ??
          "Workflow GitHub Actions berhasil dipicu. Worker akan memproses antrean teratas.",
      });
    } catch {
      setFeedback({
        type: "error",
        message: "Gagal menghubungi server saat memicu workflow.",
      });
    } finally {
      setIsTriggering(false);
    }
  }

  async function handleReorder(id: string, direction: "up" | "down") {
    if (busyItemId) {
      return;
    }
    setBusyItemId(id);
    setFeedback(null);

    try {
      const res = await fetch("/api/queue", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, direction }),
      });
      const data = (await res.json()) as {
        items?: VideoQueueItem[];
        summary?: QueueSummary;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({
          type: "error",
          message: data.error ?? "Gagal mengubah urutan antrean.",
        });
        return;
      }

      if (data.items && data.summary) {
        setItems(data.items);
        setSummary(data.summary);
      }
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Gagal menghubungi server saat mengubah urutan.",
      });
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleDelete(item: VideoQueueItem) {
    if (busyItemId || item.status === "PROCESSING") {
      return;
    }
    setBusyItemId(item.id);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/queue?id=${encodeURIComponent(item.id)}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { ok?: boolean; error?: string };

      if (!res.ok) {
        setFeedback({
          type: "error",
          message: data.error ?? "Gagal menghapus item antrean.",
        });
        return;
      }

      setFeedback({
        type: "success",
        message: `Video "${item.title ?? item.youtube_video_id}" dihapus dari antrean.`,
      });
      await refreshQueue(false);
    } catch {
      setFeedback({
        type: "error",
        message: "Gagal menghubungi server saat menghapus item.",
      });
    } finally {
      setBusyItemId(null);
    }
  }

  const statCards = [
    {
      label: "Menunggu Antrean",
      value: summary.queuedCount,
      accent: "text-zinc-100",
      icon: Clock,
      iconBg: "bg-zinc-800 text-zinc-300",
    },
    {
      label: "Sedang Diproses",
      value: summary.processingCount,
      accent: "text-sky-300",
      icon: SpinnerGap,
      iconBg: "bg-sky-500/15 text-sky-400",
    },
    {
      label: "Selesai",
      value: summary.completedCount,
      accent: "text-emerald-300",
      icon: CheckCircle,
      iconBg: "bg-emerald-500/15 text-emerald-400",
    },
    {
      label: "Gagal",
      value: summary.failedCount,
      accent: "text-rose-300",
      icon: XCircle,
      iconBg: "bg-rose-500/15 text-rose-400",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            Antrean Produksi Klip
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Kelola antrean FIFO YouTube untuk diproses menjadi klip vertikal
            9:16 oleh worker harian.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => refreshQueue(true)}
            disabled={isRefreshing || !hasSupabase}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-zinc-800 bg-[#121215] px-3.5 py-2 text-sm font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <ArrowsClockwise
              size={16}
              aria-hidden="true"
              className={isRefreshing ? "animate-spin" : undefined}
            />
            <span>{isRefreshing ? "Menyegarkan..." : "Segarkan"}</span>
          </button>

          <button
            type="button"
            onClick={handleTogglePause}
            disabled={!hasSupabase || isTogglingPause}
            className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 ${
              isPaused
                ? "border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 focus-visible:ring-amber-400"
                : "border-zinc-800 bg-[#121215] text-zinc-200 hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-200 focus-visible:ring-emerald-400"
            }`}
          >
            {isPaused ? (
              <Play size={16} weight="bold" aria-hidden="true" />
            ) : (
              <Pause size={16} weight="bold" aria-hidden="true" />
            )}
            <span>
              {isTogglingPause
                ? "Menyimpan..."
                : isPaused
                  ? "Lanjutkan Antrean"
                  : "Pause Antrean"}
            </span>
          </button>

          <button
            type="button"
            onClick={handleTriggerNow}
            disabled={!hasGithub || isTriggering}
            title={
              !hasGithub
                ? "Lengkapi GITHUB_PAT, GITHUB_OWNER, dan GITHUB_REPO untuk mengaktifkan pemicu manual."
                : undefined
            }
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-800 disabled:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <Lightning size={16} weight="bold" aria-hidden="true" />
            <span>{isTriggering ? "Memicu..." : "Proses Sekarang"}</span>
          </button>
        </div>
      </div>

      <SetupNotice hasSupabase={hasSupabase} hasGithub={hasGithub} />

      {!hasGithub && (
        <p className="text-xs text-zinc-400">
          Tombol <span className="font-medium text-zinc-200">Proses Sekarang</span>{" "}
          dinonaktifkan karena kredensial GitHub Actions belum lengkap.
        </p>
      )}

      <section
        aria-label="Jadwal dan countdown auto-clipping"
        className={`flex flex-col gap-3 rounded-xl border px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5 ${
          isPaused
            ? "border-amber-500/40 bg-amber-500/10"
            : "border-zinc-800 bg-[#121215]"
        }`}
      >
        <div className="flex items-start gap-3 sm:items-center">
          <span
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg sm:mt-0 ${
              isPaused
                ? "bg-amber-500/20 text-amber-300"
                : hasPendingWork
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "bg-zinc-800 text-zinc-400"
            }`}
          >
            {isPaused ? (
              <Pause size={18} weight="bold" aria-hidden="true" />
            ) : (
              <Clock size={18} weight="bold" aria-hidden="true" />
            )}
          </span>
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-zinc-100">
                {isPaused
                  ? "Auto-Clipping Dijeda"
                  : hasPendingWork
                    ? "Auto-Clipping Berikutnya"
                    : "Antrean Kosong"}
              </p>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  isPaused
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                    : hasPendingWork
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-zinc-700 bg-zinc-800/80 text-zinc-300"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    isPaused
                      ? "bg-amber-400"
                      : hasPendingWork
                        ? "animate-pulse bg-emerald-400"
                        : "bg-zinc-500"
                  }`}
                />
                {isPaused ? "Dijeda" : hasPendingWork ? "Aktif" : "Siaga"}
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              {isPaused
                ? "Jadwal cron harian 07:00 WIB (00:00 UTC) dilewati sementara. Tombol Proses Sekarang tetap dapat digunakan."
                : hasPendingWork
                  ? "Worker harian berjalan otomatis setiap 07:00 WIB (00:00 UTC)."
                  : "Tidak ada video menunggu. Jadwal rutin harian tetap di 07:00 WIB (00:00 UTC)."}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800/80 pt-2.5 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
            {isPaused
              ? "Status Jadwal"
              : hasPendingWork
                ? "Hitung Mundur"
                : "Jadwal Harian"}
          </span>
          <span
            className={`font-mono text-xl font-semibold tabular-nums tracking-tight ${
              isPaused
                ? "text-amber-300"
                : hasPendingWork
                  ? "text-emerald-300"
                  : "text-zinc-400"
            }`}
          >
            {isPaused
              ? "DIJEDA"
              : hasPendingWork
                ? countdownText
                : "07:00 WIB"}
          </span>
        </div>
      </section>

      <section
        aria-label="Ringkasan status antrean"
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
      >
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-xl border border-zinc-800 bg-[#121215] p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-400">
                  {card.label}
                </span>
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-lg ${card.iconBg}`}
                >
                  <Icon size={15} weight="bold" aria-hidden="true" />
                </span>
              </div>
              <p
                className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${card.accent}`}
              >
                {card.value}
              </p>
            </div>
          );
        })}
      </section>

      <section
        aria-label="Tambah video ke antrean"
        className="rounded-xl border border-zinc-800 bg-[#121215] p-4 sm:p-5"
      >
        <form
          onSubmit={handleEnqueue}
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <div className="flex-1 space-y-1.5">
            <label
              htmlFor="youtube-url-input"
              className="block text-sm font-medium text-zinc-200"
            >
              Tambah ke Antrean
            </label>
            <input
              id="youtube-url-input"
              type="url"
              required
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              disabled={!hasSupabase || isSubmitting}
              placeholder="https://www.youtube.com/watch?v=..."
              className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            />
          </div>
          <button
            type="submit"
            disabled={!hasSupabase || isSubmitting || !youtubeUrl.trim()}
            className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-800 disabled:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <Plus size={16} weight="bold" aria-hidden="true" />
            <span>
              {isSubmitting ? "Menambahkan..." : "Tambah ke Antrean"}
            </span>
          </button>
        </form>
      </section>

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === "error"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          {feedback.type === "error" ? (
            <WarningCircle
              size={18}
              weight="bold"
              className="mt-0.5 shrink-0 text-rose-400"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle
              size={18}
              weight="bold"
              className="mt-0.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      <section
        aria-label="Daftar antrean video FIFO"
        className="rounded-xl border border-zinc-800 bg-[#121215]"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold text-zinc-100">
            Tabel Antrean FIFO
          </h2>
          <span className="font-mono text-xs text-zinc-400">
            {items.length} item
          </span>
        </div>

        {items.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm font-medium text-zinc-300">
              Antrean masih kosong
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              Tempel URL YouTube di atas untuk mulai memproduksi klip vertikal.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-xs uppercase tracking-wider text-zinc-400">
                    <th className="px-4 py-3 font-medium">#</th>
                    <th className="px-4 py-3 font-medium">Video YouTube</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Ditambahkan</th>
                    <th className="px-4 py-3 text-right font-medium">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {items.map((item) => {
                    const activeOrder = activeOrderMap.get(item.id);
                    const reorderIdx = reorderableIds.indexOf(item.id);
                    const canReorder = reorderIdx !== -1;
                    const isFirstReorderable = reorderIdx === 0;
                    const isLastReorderable =
                      reorderIdx === reorderableIds.length - 1;
                    const isBusy = busyItemId === item.id;
                    const displayTitle =
                      item.title ?? "Menunggu metadata video...";

                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-zinc-900/60"
                      >
                        <td className="px-4 py-3.5 align-top font-mono text-xs text-zinc-400">
                          {activeOrder ? (
                            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-zinc-700 bg-zinc-800 px-1.5 font-semibold text-zinc-200">
                              #{activeOrder}
                            </span>
                          ) : (
                            <span className="text-zinc-500">—</span>
                          )}
                        </td>
                        <td className="max-w-md px-4 py-3.5 align-top">
                          <div className="space-y-1">
                            <p className="font-medium text-zinc-100">
                              {displayTitle}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="rounded border border-zinc-800 bg-[#09090B] px-1.5 py-0.5 font-mono text-zinc-300">
                                {item.youtube_video_id}
                              </span>
                              <a
                                href={item.youtube_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                              >
                                <span>Buka YouTube</span>
                                <ArrowSquareOut size={13} aria-hidden="true" />
                              </a>
                            </div>
                            {item.error_log && (
                              <p
                                className={
                                  item.status === "SKIPPED"
                                    ? "mt-1.5 rounded-md border border-zinc-700/80 bg-zinc-800/60 px-2.5 py-1.5 text-xs text-zinc-300"
                                    : "mt-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 font-mono text-xs text-rose-200"
                                }
                              >
                                {item.error_log}
                              </p>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <div className="flex flex-col items-start gap-1.5">
                            <StatusBadge status={item.status} />
                            {item.retry_count > 0 && (
                              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                                Percobaan {item.retry_count}/3
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 align-top text-xs text-zinc-400">
                          {formatRelativeOrDate(item.created_at)}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <div className="flex items-center justify-end gap-1.5">
                            {canReorder && (
                              <>
                                <button
                                  type="button"
                                  aria-label={`Geser naik ${displayTitle}`}
                                  title="Geser Naik"
                                  disabled={isFirstReorderable || isBusy}
                                  onClick={() => handleReorder(item.id, "up")}
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                                >
                                  <ArrowUp size={15} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Geser turun ${displayTitle}`}
                                  title="Geser Turun"
                                  disabled={isLastReorderable || isBusy}
                                  onClick={() => handleReorder(item.id, "down")}
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                                >
                                  <ArrowDown size={15} aria-hidden="true" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              aria-label={`Hapus ${displayTitle}`}
                              title="Hapus"
                              disabled={
                                item.status === "PROCESSING" || isBusy
                              }
                              onClick={() => handleDelete(item)}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-rose-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              <Trash size={15} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Stack */}
            <div className="divide-y divide-zinc-800 md:hidden">
              {items.map((item) => {
                const activeOrder = activeOrderMap.get(item.id);
                const reorderIdx = reorderableIds.indexOf(item.id);
                const canReorder = reorderIdx !== -1;
                const isFirstReorderable = reorderIdx === 0;
                const isLastReorderable =
                  reorderIdx === reorderableIds.length - 1;
                const isBusy = busyItemId === item.id;
                const displayTitle =
                  item.title ?? "Menunggu metadata video...";

                return (
                  <div key={item.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {activeOrder && (
                          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-zinc-700 bg-zinc-800 px-1.5 font-mono text-xs font-semibold text-zinc-200">
                            #{activeOrder}
                          </span>
                        )}
                        <StatusBadge status={item.status} />
                        {item.retry_count > 0 && (
                          <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                            Percobaan {item.retry_count}/3
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-zinc-400">
                        {formatRelativeOrDate(item.created_at)}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <p className="text-sm font-medium text-zinc-100">
                        {displayTitle}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded border border-zinc-800 bg-[#09090B] px-1.5 py-0.5 font-mono text-zinc-300">
                          {item.youtube_video_id}
                        </span>
                        <a
                          href={item.youtube_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded text-emerald-400 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        >
                          <span>Buka YouTube</span>
                          <ArrowSquareOut size={13} aria-hidden="true" />
                        </a>
                      </div>
                    </div>

                    {item.error_log && (
                      <p
                        className={
                          item.status === "SKIPPED"
                            ? "rounded-md border border-zinc-700/80 bg-zinc-800/60 px-2.5 py-1.5 text-xs text-zinc-300"
                            : "rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 font-mono text-xs text-rose-200"
                        }
                      >
                        {item.error_log}
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {canReorder && (
                        <>
                          <button
                            type="button"
                            aria-label={`Geser naik ${displayTitle}`}
                            title="Geser Naik"
                            disabled={isFirstReorderable || isBusy}
                            onClick={() => handleReorder(item.id, "up")}
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <ArrowUp size={15} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Geser turun ${displayTitle}`}
                            title="Geser Turun"
                            disabled={isLastReorderable || isBusy}
                            onClick={() => handleReorder(item.id, "down")}
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <ArrowDown size={15} aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label={`Hapus ${displayTitle}`}
                        title="Hapus"
                        disabled={item.status === "PROCESSING" || isBusy}
                        onClick={() => handleDelete(item)}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-[#09090B] text-rose-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <Trash size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
