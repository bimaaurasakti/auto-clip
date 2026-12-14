"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowsClockwise,
  ArrowSquareOut,
  CalendarBlank,
  ChatCircle,
  Check,
  CheckCircle,
  Clock,
  CloudArrowUp,
  Copy,
  DownloadSimple,
  Eye,
  Heart,
  MinusCircle,
  Quotes,
  Scissors,
  SpinnerGap,
  TextT,
  Trash,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  formatClipDuration,
  formatCompactNumber,
  formatRelativeOrDate,
  formatScheduledDateTime,
  formatSecondsToTimestamp,
  PLATFORM_LABELS,
  resolvePlatformPublishSummaries,
  type PlatformPublishSummary,
} from "@/lib/format";
import {
  getNextPrimeTimeSlots,
  parseDateTimeLocalToIso,
  toDateTimeLocalValue,
} from "@/lib/scheduler";
import {
  findActiveSubtitleText,
  updateSegmentText,
} from "@/lib/subtitle";
import {
  PUBLISH_PLATFORMS,
  type ClipItem,
  type PublishPlatform,
  type SubtitleSegment,
} from "@/lib/types";

interface ClipCardProps {
  clip: ClipItem;
  mode: "review" | "gallery";
}

const PLATFORM_TABS: { id: PublishPlatform; label: string }[] = [
  { id: "youtube", label: PLATFORM_LABELS.youtube },
  { id: "tiktok", label: PLATFORM_LABELS.tiktok },
  { id: "instagram", label: PLATFORM_LABELS.instagram },
];

const YT_TITLE_MAX_LENGTH = 100;

function isPublishPlatform(value: string): value is PublishPlatform {
  return (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

function normalizeInitialPlatforms(raw: string[]): PublishPlatform[] {
  const valid = raw
    .map((p) => p.trim().toLowerCase())
    .filter(isPublishPlatform);
  return valid.length > 0 ? Array.from(new Set(valid)) : [...PUBLISH_PLATFORMS];
}

function getLockedPublishedPlatforms(clip: ClipItem): Set<PublishPlatform> {
  const locked = new Set<PublishPlatform>();
  const results = clip.publish_results ?? {};
  for (const platform of PUBLISH_PLATFORMS) {
    const entry = results[platform];
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      String((entry as { status?: unknown }).status ?? "").toUpperCase() ===
        "PUBLISHED"
    ) {
      locked.add(platform);
    }
  }
  return locked;
}

function PlatformStatusRow({ item }: { item: PlatformPublishSummary }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-zinc-800/90 bg-[#121215] px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-zinc-200">{item.label}</span>

        {item.state === "PUBLISHED" ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
            <CheckCircle size={14} weight="fill" aria-hidden="true" />
            <span>Terbit</span>
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-200 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <span>Buka</span>
                <ArrowSquareOut size={12} aria-hidden="true" />
              </a>
            )}
          </span>
        ) : item.state === "SCHEDULED" ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
            <CalendarBlank size={14} weight="bold" aria-hidden="true" />
            <span>Terjadwal</span>
          </span>
        ) : item.state === "PUBLISHING" ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-sky-300">
            <SpinnerGap
              size={14}
              weight="bold"
              className="animate-spin"
              aria-hidden="true"
            />
            <span>Sedang mengunggah...</span>
          </span>
        ) : item.state === "FAILED" ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-rose-300">
            <XCircle size={14} weight="fill" aria-hidden="true" />
            <span>Gagal</span>
          </span>
        ) : item.state === "SKIPPED" ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-400">
            <MinusCircle size={14} weight="fill" aria-hidden="true" />
            <span>Dilewati</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-zinc-400">
            <Clock size={14} aria-hidden="true" />
            <span>Menunggu</span>
          </span>
        )}
      </div>

      {item.error && (
        <p className="break-words font-mono text-[11px] leading-relaxed text-rose-300/90">
          {item.error}
        </p>
      )}
    </div>
  );
}

export function ClipCard({ clip, mode }: ClipCardProps) {
  const router = useRouter();
  const baseFieldId = useId();

  const [currentClip, setCurrentClip] = useState<ClipItem>(clip);
  const [activePlatform, setActivePlatform] =
    useState<PublishPlatform>("youtube");
  const [copied, setCopied] = useState(false);

  const [ytTitle, setYtTitle] = useState<string>(clip.yt_title ?? "");
  const [ytDescription, setYtDescription] = useState<string>(
    clip.yt_description ?? "",
  );
  const [tiktokCaption, setTiktokCaption] = useState<string>(
    clip.tiktok_caption ?? "",
  );
  const [igCaption, setIgCaption] = useState<string>(clip.ig_caption ?? "");
  const [selectedPlatforms, setSelectedPlatforms] = useState<PublishPlatform[]>(
    () => normalizeInitialPlatforms(clip.target_platforms),
  );

  const [confirmingReject, setConfirmingReject] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<
    "approve" | "reject" | "retrim" | "subtitle" | null
  >(null);
  const [trimOpen, setTrimOpen] = useState(false);
  const [trimStart, setTrimStart] = useState<number>(clip.start_time);
  const [trimEnd, setTrimEnd] = useState<number>(clip.end_time);
  const [subtitleOpen, setSubtitleOpen] = useState(false);
  const [editableSegments, setEditableSegments] = useState<SubtitleSegment[]>(
    () => clip.subtitle_segments ?? [],
  );
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(
    Boolean(clip.scheduled_at),
  );
  const [scheduleLocalInput, setScheduleLocalInput] = useState<string>(() =>
    clip.scheduled_at
      ? toDateTimeLocalValue(clip.scheduled_at)
      : (getNextPrimeTimeSlots()[0]?.localInputValue ?? ""),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionInfo, setActionInfo] = useState<string | null>(null);

  const serverPublishHash = JSON.stringify(clip.publish_results ?? {});

  useEffect(() => {
    setCurrentClip((prev) => ({
      ...prev,
      start_time: clip.start_time,
      end_time: clip.end_time,
      r2_object_key: clip.r2_object_key,
      clean_r2_object_key: clip.clean_r2_object_key,
      video_url: clip.video_url,
      subtitle_segments: clip.subtitle_segments,
      validation_status: clip.validation_status,
      publish_results: clip.publish_results,
      target_platforms: clip.target_platforms,
      scheduled_at: clip.scheduled_at,
      validated_at: clip.validated_at,
      views_count: clip.views_count,
      likes_count: clip.likes_count,
      comments_count: clip.comments_count,
      last_synced_at: clip.last_synced_at,
    }));
    setTrimStart(clip.start_time);
    setTrimEnd(clip.end_time);
    setEditableSegments(clip.subtitle_segments ?? []);
    if (clip.scheduled_at) {
      setScheduleEnabled(true);
      setScheduleLocalInput(toDateTimeLocalValue(clip.scheduled_at));
    }
  }, [
    clip.start_time,
    clip.end_time,
    clip.r2_object_key,
    clip.video_url,
    clip.validation_status,
    clip.scheduled_at,
    clip.validated_at,
    clip.views_count,
    clip.likes_count,
    clip.comments_count,
    clip.last_synced_at,
    clip.target_platforms,
    serverPublishHash,
  ]);

  if (mode === "review" && currentClip.validation_status === "REJECTED") {
    return null;
  }

  const isEditable =
    mode === "review" &&
    (currentClip.validation_status === "PENDING_REVIEW" ||
      currentClip.validation_status === "PARTIAL_FAILED");

  const lockedPublished = getLockedPublishedPlatforms(currentClip);
  const trimmedYtTitleLength = ytTitle.trim().length;
  const isYtTitleTooLong = trimmedYtTitleLength > YT_TITLE_MAX_LENGTH;

  const startFormatted = formatSecondsToTimestamp(currentClip.start_time);
  const endFormatted = formatSecondsToTimestamp(currentClip.end_time);
  const durationFormatted = formatClipDuration(
    currentClip.start_time,
    currentClip.end_time,
  );

  const platformSummaries = resolvePlatformPublishSummaries(currentClip);
  const shouldShowPublishSummaries =
    currentClip.validation_status !== "PENDING_REVIEW" ||
    Object.keys(currentClip.publish_results ?? {}).length > 0;
  const shouldShowAnalytics =
    currentClip.validation_status === "PUBLISHED" ||
    currentClip.views_count > 0 ||
    currentClip.likes_count > 0 ||
    currentClip.comments_count > 0;
  const primeTimeSlots = getNextPrimeTimeSlots();

  function getActiveCopyText(): string {
    if (isEditable) {
      if (activePlatform === "youtube") {
        const parts = [ytTitle, ytDescription].filter((v) =>
          Boolean(v && v.trim()),
        );
        return parts.join("\n\n");
      }
      if (activePlatform === "tiktok") {
        return tiktokCaption.trim();
      }
      return igCaption.trim();
    }

    if (activePlatform === "youtube") {
      const parts = [currentClip.yt_title, currentClip.yt_description].filter(
        (v): v is string => Boolean(v && v.trim()),
      );
      return parts.join("\n\n");
    }
    if (activePlatform === "tiktok") {
      return currentClip.tiktok_caption ?? "";
    }
    return currentClip.ig_caption ?? "";
  }

  async function handleCopyText() {
    const text = getActiveCopyText();
    if (!text) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  function handleToggleTargetPlatform(platform: PublishPlatform) {
    if (lockedPublished.has(platform) || submittingAction !== null) {
      return;
    }
    setActionError(null);
    setSelectedPlatforms((prev) => {
      if (prev.includes(platform)) {
        return prev.filter((item) => item !== platform);
      }
      return [...prev, platform];
    });
  }

  async function handleApproveAndPublish() {
    if (!isEditable || submittingAction !== null) {
      return;
    }
    if (selectedPlatforms.length === 0) {
      setActionError("Pilih minimal satu platform tujuan publikasi.");
      return;
    }
    if (isYtTitleTooLong) {
      setActionError(
        `Judul YouTube Shorts maksimal ${YT_TITLE_MAX_LENGTH} karakter.`,
      );
      return;
    }

    const parsedScheduledIso = scheduleEnabled
      ? parseDateTimeLocalToIso(scheduleLocalInput)
      : null;
    if (scheduleEnabled && !parsedScheduledIso) {
      setActionError("Pilih tanggal dan waktu jadwal publikasi yang valid.");
      return;
    }

    setSubmittingAction("approve");
    setConfirmingReject(false);
    setActionError(null);
    setActionInfo(null);

    try {
      const response = await fetch(
        `/api/clips/${encodeURIComponent(currentClip.id)}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ytTitle,
            ytDescription,
            tiktokCaption,
            igCaption,
            targetPlatforms: selectedPlatforms,
            scheduledAt: parsedScheduledIso,
          }),
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        item?: ClipItem;
      };

      if (!response.ok) {
        setActionError(
          payload.error ?? "Gagal memicu publikasi klip ke GitHub Actions.",
        );
        return;
      }

      if (payload.item) {
        setCurrentClip(payload.item);
      } else {
        setCurrentClip((prev) => ({
          ...prev,
          validation_status: "PUBLISHING",
          target_platforms: selectedPlatforms,
          scheduled_at: parsedScheduledIso,
          yt_title: ytTitle.trim() || null,
          yt_description: ytDescription.trim() || null,
          tiktok_caption: tiktokCaption.trim() || null,
          ig_caption: igCaption.trim() || null,
        }));
      }

      setActionInfo(
        payload.message ??
          (scheduleEnabled
            ? "Klip dijadwalkan untuk publikasi otomatis."
            : "Workflow publish_clip.yml berhasil dipicu di GitHub Actions."),
      );
      router.refresh();
    } catch {
      setActionError("Gagal menghubungi server saat menerbitkan klip.");
    } finally {
      setSubmittingAction(null);
    }
  }

  const trimDuration = trimEnd - trimStart;
  const isTrimDurationValid = trimDuration >= 5 && trimDuration <= 90;
  const hasTrimChanged =
    Math.abs(trimStart - currentClip.start_time) >= 0.05 ||
    Math.abs(trimEnd - currentClip.end_time) >= 0.05;
  const trimRangeMin = Math.max(0, Math.floor(currentClip.start_time - 30));
  const trimRangeMax = Math.ceil(currentClip.end_time + 30);

  async function handleApplyRetrim() {
    if (!isEditable || submittingAction !== null || !isTrimDurationValid || !hasTrimChanged) {
      return;
    }

    setSubmittingAction("retrim");
    setConfirmingReject(false);
    setActionError(null);
    setActionInfo(null);

    try {
      const response = await fetch(
        `/api/clips/${encodeURIComponent(currentClip.id)}/retrim`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            startTime: trimStart,
            endTime: trimEnd,
          }),
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        item?: ClipItem;
      };

      if (!response.ok) {
        setActionError(
          payload.error ?? "Gagal memicu Re-Trim klip di GitHub Actions.",
        );
        return;
      }

      if (payload.item) {
        setCurrentClip(payload.item);
      } else {
        setCurrentClip((prev) => ({
          ...prev,
          start_time: trimStart,
          end_time: trimEnd,
        }));
      }

      setActionInfo(
        payload.message ??
          "Workflow rerender_clip.yml berhasil dipicu. Klik Segarkan Status setelah beberapa saat.",
      );
      router.refresh();
    } catch {
      setActionError("Gagal menghubungi server saat memproses Re-Trim.");
    } finally {
      setSubmittingAction(null);
    }
  }

  const savedSegments = currentClip.subtitle_segments ?? [];
  const hasSubtitleChanged =
    JSON.stringify(editableSegments) !== JSON.stringify(savedSegments);
  const activeSubtitle = subtitleOpen
    ? findActiveSubtitleText(editableSegments, videoTimeSec)
    : null;

  function handleSeekToSegment(sec: number) {
    if (!videoRef.current) return;
    videoRef.current.currentTime = sec;
    void videoRef.current.play().catch(() => {});
  }

  async function handleSaveSubtitle() {
    if (
      !isEditable ||
      submittingAction !== null ||
      editableSegments.length === 0 ||
      !hasSubtitleChanged
    ) {
      return;
    }

    setSubmittingAction("subtitle");
    setConfirmingReject(false);
    setActionError(null);
    setActionInfo(null);

    try {
      const response = await fetch(
        `/api/clips/${encodeURIComponent(currentClip.id)}/subtitle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subtitleSegments: editableSegments }),
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        item?: ClipItem;
      };

      if (!response.ok) {
        setActionError(
          payload.error ?? "Gagal memicu rerender subtitle klip.",
        );
        return;
      }

      if (payload.item) {
        setCurrentClip(payload.item);
        setEditableSegments(payload.item.subtitle_segments ?? editableSegments);
      }

      setActionInfo(
        payload.message ??
          "Subtitle disimpan & rerender dipicu. Klik Segarkan Status setelah proses selesai.",
      );
      router.refresh();
    } catch {
      setActionError("Gagal menghubungi server saat menyimpan subtitle.");
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleConfirmReject() {
    if (!isEditable || submittingAction !== null) {
      return;
    }

    setSubmittingAction("reject");
    setActionError(null);
    setActionInfo(null);

    try {
      const response = await fetch(
        `/api/clips/${encodeURIComponent(currentClip.id)}/reject`,
        {
          method: "POST",
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        item?: ClipItem;
      };

      if (!response.ok) {
        setActionError(
          payload.error ?? "Gagal menolak klip dan menghapus file R2.",
        );
        return;
      }

      setConfirmingReject(false);
      setCurrentClip((prev) =>
        payload.item ? payload.item : { ...prev, validation_status: "REJECTED" },
      );
      router.refresh();
    } catch {
      setActionError("Gagal menghubungi server saat menolak klip.");
    } finally {
      setSubmittingAction(null);
    }
  }

  const activeCopyText = getActiveCopyText();
  const isRetryingPartial =
    currentClip.validation_status === "PARTIAL_FAILED";

  return (
    <article className="flex flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#121215]">
      <div className="border-b border-zinc-800 bg-[#09090B] p-3">
        <div className="relative mx-auto aspect-[9/16] max-h-[520px] w-full overflow-hidden rounded-xl bg-black">
          <video
            ref={videoRef}
            src={currentClip.video_url}
            poster={currentClip.thumbnail_url ?? undefined}
            controls
            preload="metadata"
            playsInline
            onTimeUpdate={(e) => setVideoTimeSec(e.currentTarget.currentTime)}
            className="h-full w-full object-contain"
          />
          {activeSubtitle && (
            <div
              aria-live="polite"
              className="pointer-events-none absolute inset-x-4 bottom-14 flex flex-wrap justify-center gap-1 rounded-lg bg-black/75 px-3 py-1.5 text-center shadow-lg"
            >
              {activeSubtitle.words.map((word, idx) => (
                <span
                  key={`${idx}-${word}`}
                  className={`text-sm font-extrabold uppercase tracking-wide ${
                    idx === activeSubtitle.activeWordIndex
                      ? "text-amber-300"
                      : "text-white"
                  }`}
                >
                  {word}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusBadge status={currentClip.validation_status} />
          <span className="text-xs text-zinc-400">
            {formatRelativeOrDate(currentClip.created_at)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#09090B] px-2.5 py-1 font-mono text-zinc-200">
            <Clock size={13} aria-hidden="true" />
            <span>
              {startFormatted} – {endFormatted} ({durationFormatted})
            </span>
          </span>

          {currentClip.validation_status !== "REJECTED" && (
            <a
              href={currentClip.video_url}
              download
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-medium text-emerald-300 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <DownloadSimple size={14} weight="bold" aria-hidden="true" />
              <span>Unduh MP4</span>
            </a>
          )}

          {currentClip.video_queue && (
            <a
              href={currentClip.video_queue.youtube_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-zinc-800 bg-[#09090B] px-2.5 py-1 text-zinc-300 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:border-zinc-700 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <span className="max-w-[160px] truncate">
                {currentClip.video_queue.title ??
                  currentClip.video_queue.youtube_video_id}
              </span>
              <ArrowSquareOut size={13} aria-hidden="true" />
            </a>
          )}

          {currentClip.scheduled_at && (
            <span className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-amber-200">
              <CalendarBlank size={13} weight="bold" aria-hidden="true" />
              <span>Jadwal: {formatScheduledDateTime(currentClip.scheduled_at)}</span>
            </span>
          )}
        </div>

        {currentClip.hook_text && (
          <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-emerald-400">
              <Quotes size={13} weight="fill" aria-hidden="true" />
              <span>Hook Utama</span>
            </div>
            <p className="mt-1 text-sm font-medium leading-relaxed text-zinc-100">
              {currentClip.hook_text}
            </p>
          </div>
        )}

        <div className="flex flex-1 flex-col rounded-xl border border-zinc-800 bg-[#09090B] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2.5">
            <div
              role="tablist"
              aria-label="Platform copywriting"
              className="flex flex-wrap gap-1"
            >
              {PLATFORM_TABS.map((tab) => {
                const isSelected = activePlatform === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => {
                      setActivePlatform(tab.id);
                      setCopied(false);
                    }}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      isSelected
                        ? "bg-zinc-800 text-zinc-50"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleCopyText}
              disabled={!activeCopyText}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:border-zinc-700 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {copied ? (
                <>
                  <Check
                    size={13}
                    weight="bold"
                    className="text-emerald-400"
                    aria-hidden="true"
                  />
                  <span className="text-emerald-300">Tersalin</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span>Salin Teks</span>
                </>
              )}
            </button>
          </div>

          <div role="tabpanel" className="mt-3 flex-1 space-y-3 text-xs">
            {isEditable ? (
              activePlatform === "youtube" ? (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`${baseFieldId}-yt-title`}
                        className="text-[11px] font-medium text-zinc-300"
                      >
                        Judul YouTube Shorts
                      </label>
                      <span
                        className={`font-mono text-[11px] ${
                          isYtTitleTooLong
                            ? "font-semibold text-rose-400"
                            : trimmedYtTitleLength >= 90
                              ? "text-amber-300"
                              : "text-zinc-400"
                        }`}
                      >
                        {trimmedYtTitleLength}/{YT_TITLE_MAX_LENGTH}
                      </span>
                    </div>
                    <input
                      id={`${baseFieldId}-yt-title`}
                      type="text"
                      value={ytTitle}
                      onChange={(e) => setYtTitle(e.target.value)}
                      disabled={submittingAction !== null}
                      placeholder="Judul padat SEO + #Shorts"
                      className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${baseFieldId}-yt-desc`}
                      className="block text-[11px] font-medium text-zinc-300"
                    >
                      Deskripsi YouTube Shorts
                    </label>
                    <textarea
                      id={`${baseFieldId}-yt-desc`}
                      rows={4}
                      value={ytDescription}
                      onChange={(e) => setYtDescription(e.target.value)}
                      disabled={submittingAction !== null}
                      placeholder="Deskripsi singkat dan hashtag YouTube Shorts..."
                      className="w-full resize-y rounded-lg border border-zinc-800 bg-[#121215] px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                    />
                  </div>
                </>
              ) : activePlatform === "tiktok" ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor={`${baseFieldId}-tiktok-caption`}
                    className="block text-[11px] font-medium text-zinc-300"
                  >
                    Caption TikTok
                  </label>
                  <textarea
                    id={`${baseFieldId}-tiktok-caption`}
                    rows={5}
                    value={tiktokCaption}
                    onChange={(e) => setTiktokCaption(e.target.value)}
                    disabled={submittingAction !== null}
                    placeholder="Caption pancingan komentar & hashtag TikTok..."
                    className="w-full resize-y rounded-lg border border-zinc-800 bg-[#121215] px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label
                    htmlFor={`${baseFieldId}-ig-caption`}
                    className="block text-[11px] font-medium text-zinc-300"
                  >
                    Caption Instagram Reels
                  </label>
                  <textarea
                    id={`${baseFieldId}-ig-caption`}
                    rows={5}
                    value={igCaption}
                    onChange={(e) => setIgCaption(e.target.value)}
                    disabled={submittingAction !== null}
                    placeholder="Caption informatif & CTA simpan/bagikan untuk Reels..."
                    className="w-full resize-y rounded-lg border border-zinc-800 bg-[#121215] px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                  />
                </div>
              )
            ) : activePlatform === "youtube" ? (
              <>
                {currentClip.yt_title && (
                  <p className="font-semibold text-zinc-100">
                    {currentClip.yt_title}
                  </p>
                )}
                <p className="whitespace-pre-line leading-relaxed text-zinc-300">
                  {currentClip.yt_description ??
                    "Belum ada deskripsi YouTube Shorts."}
                </p>
              </>
            ) : activePlatform === "tiktok" ? (
              <p className="whitespace-pre-line leading-relaxed text-zinc-300">
                {currentClip.tiktok_caption ?? "Belum ada caption TikTok."}
              </p>
            ) : (
              <p className="whitespace-pre-line leading-relaxed text-zinc-300">
                {currentClip.ig_caption ?? "Belum ada caption Instagram Reels."}
              </p>
            )}
          </div>
        </div>

        {shouldShowAnalytics && (
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-[#09090B] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                Analitik Performa
              </span>
              {currentClip.last_synced_at && (
                <span className="text-[11px] text-zinc-400">
                  Sinkron {formatRelativeOrDate(currentClip.last_synced_at)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="flex flex-col gap-0.5 rounded-lg border border-zinc-800/90 bg-[#121215] px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <Eye size={14} className="shrink-0 text-emerald-400" aria-hidden="true" />
                  <span className="font-mono font-semibold tabular-nums text-zinc-100">
                    {formatCompactNumber(currentClip.views_count)}
                  </span>
                </div>
                <span className="text-[11px] text-zinc-400">Tayangan</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-lg border border-zinc-800/90 bg-[#121215] px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <Heart size={14} className="shrink-0 text-rose-400" aria-hidden="true" />
                  <span className="font-mono font-semibold tabular-nums text-zinc-100">
                    {formatCompactNumber(currentClip.likes_count)}
                  </span>
                </div>
                <span className="text-[11px] text-zinc-400">Suka</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-lg border border-zinc-800/90 bg-[#121215] px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <ChatCircle size={14} className="shrink-0 text-sky-400" aria-hidden="true" />
                  <span className="font-mono font-semibold tabular-nums text-zinc-100">
                    {formatCompactNumber(currentClip.comments_count)}
                  </span>
                </div>
                <span className="text-[11px] text-zinc-400">Komentar</span>
              </div>
            </div>
          </div>
        )}

        {shouldShowPublishSummaries && (
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-[#09090B] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                Status Publikasi Platform
              </span>
              {mode === "gallery" &&
                currentClip.validation_status === "PARTIAL_FAILED" && (
                  <Link
                    href="/review"
                    className="text-[11px] font-medium text-amber-300 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    Coba lagi di Review
                  </Link>
                )}
            </div>
            <div className="space-y-1.5">
              {platformSummaries.map((summary) => (
                <PlatformStatusRow key={summary.platform} item={summary} />
              ))}
            </div>
          </div>
        )}
      </div>

      {mode === "review" && (
        <div className="space-y-3 border-t border-zinc-800 bg-zinc-900/50 p-4">
          {actionError && (
            <div
              role="alert"
              className="animate-panel-enter flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
            >
              <WarningCircle
                size={16}
                weight="bold"
                className="mt-0.5 shrink-0 text-rose-400"
                aria-hidden="true"
              />
              <span>{actionError}</span>
            </div>
          )}

          {actionInfo && (
            <div
              role="status"
              className="animate-panel-enter flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200"
            >
              <CheckCircle
                size={16}
                weight="bold"
                className="mt-0.5 shrink-0 text-emerald-400"
                aria-hidden="true"
              />
              <span>{actionInfo}</span>
            </div>
          )}

          {isEditable ? (
            <>
              <div className="rounded-xl border border-zinc-800/90 bg-[#09090B]/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setTrimOpen((prev) => !prev)}
                    aria-expanded={trimOpen}
                    className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-zinc-200 transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    <Scissors size={14} weight="bold" aria-hidden="true" />
                    <span>Re-Trim Waktu (Tanpa AI)</span>
                  </button>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {formatSecondsToTimestamp(trimStart)} –{" "}
                    {formatSecondsToTimestamp(trimEnd)} (
                    {formatClipDuration(trimStart, trimEnd)})
                  </span>
                </div>

                {trimOpen && (
                  <div className="animate-panel-enter mt-3 space-y-3 border-t border-zinc-800/80 pt-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <label htmlFor={`${baseFieldId}-trim-start`}>
                          Mulai
                        </label>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {formatSecondsToTimestamp(trimStart)} ({trimStart.toFixed(1)}s)
                        </span>
                      </div>
                      <input
                        id={`${baseFieldId}-trim-start`}
                        type="range"
                        min={trimRangeMin}
                        max={Math.max(trimRangeMin, trimEnd - 5)}
                        step={0.5}
                        value={trimStart}
                        disabled={submittingAction !== null}
                        onChange={(e) => setTrimStart(Number(e.target.value))}
                        className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-500"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <label htmlFor={`${baseFieldId}-trim-end`}>
                          Selesai
                        </label>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {formatSecondsToTimestamp(trimEnd)} ({trimEnd.toFixed(1)}s)
                        </span>
                      </div>
                      <input
                        id={`${baseFieldId}-trim-end`}
                        type="range"
                        min={Math.min(trimRangeMax, trimStart + 5)}
                        max={trimRangeMax}
                        step={0.5}
                        value={trimEnd}
                        disabled={submittingAction !== null}
                        onChange={(e) => setTrimEnd(Number(e.target.value))}
                        className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-500"
                      />
                    </div>

                    {!isTrimDurationValid && (
                      <p className="text-[11px] text-rose-300">
                        Durasi Re-Trim harus antara 5 hingga 90 detik.
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleApplyRetrim}
                        disabled={
                          submittingAction !== null ||
                          !isTrimDurationValid ||
                          !hasTrimChanged
                        }
                        className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                      >
                        {submittingAction === "retrim" ? (
                          <>
                            <SpinnerGap
                              size={14}
                              weight="bold"
                              className="animate-spin"
                              aria-hidden="true"
                            />
                            <span>Merender Ulang...</span>
                          </>
                        ) : (
                          <>
                            <Scissors size={14} weight="bold" aria-hidden="true" />
                            <span>Terapkan Re-Trim</span>
                          </>
                        )}
                      </button>

                      {hasTrimChanged && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrimStart(currentClip.start_time);
                            setTrimEnd(currentClip.end_time);
                          }}
                          disabled={submittingAction !== null}
                          className="inline-flex min-h-9 items-center justify-center rounded-lg border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        >
                          Atur Ulang
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-zinc-800/90 bg-[#09090B]/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSubtitleOpen((prev) => !prev)}
                    aria-expanded={subtitleOpen}
                    className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-zinc-200 transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    <TextT size={14} weight="bold" aria-hidden="true" />
                    <span>Edit Subtitle (Live Preview)</span>
                  </button>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {editableSegments.length} segmen
                  </span>
                </div>

                {subtitleOpen && (
                  <div className="animate-panel-enter mt-3 space-y-2.5 border-t border-zinc-800/80 pt-3">
                    {editableSegments.length === 0 ? (
                      <p className="text-[11px] text-zinc-400">
                        Data subtitle belum tersedia untuk klip ini. Gunakan Re-Trim atau render ulang klip untuk menghasilkan segmen subtitle yang dapat diedit.
                      </p>
                    ) : (
                      <>
                        <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                          {editableSegments.map((seg, idx) => (
                            <div
                              key={`${idx}-${seg.start}`}
                              className="flex items-start gap-2"
                            >
                              <button
                                type="button"
                                onClick={() => handleSeekToSegment(seg.start)}
                                title="Lompat ke detik ini"
                                className="mt-1.5 shrink-0 rounded border border-zinc-800 bg-[#121215] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-300 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                              >
                                {formatSecondsToTimestamp(seg.start)}
                              </button>
                              <input
                                type="text"
                                aria-label={`Subtitle segmen ${idx + 1}`}
                                value={seg.words.map((w) => w.word).join(" ")}
                                disabled={submittingAction !== null}
                                onChange={(e) => {
                                  const nextText = e.target.value;
                                  setEditableSegments((prev) =>
                                    prev.map((item, itemIdx) =>
                                      itemIdx === idx
                                        ? updateSegmentText(item, nextText)
                                        : item,
                                    ),
                                  );
                                }}
                                className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                              />
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={handleSaveSubtitle}
                            disabled={
                              submittingAction !== null || !hasSubtitleChanged
                            }
                            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            {submittingAction === "subtitle" ? (
                              <>
                                <SpinnerGap
                                  size={14}
                                  weight="bold"
                                  className="animate-spin"
                                  aria-hidden="true"
                                />
                                <span>Merender Subtitle...</span>
                              </>
                            ) : (
                              <>
                                <TextT size={14} weight="bold" aria-hidden="true" />
                                <span>Simpan &amp; Rerender Subtitle</span>
                              </>
                            )}
                          </button>

                          {hasSubtitleChanged && (
                            <button
                              type="button"
                              onClick={() => setEditableSegments(savedSegments)}
                              disabled={submittingAction !== null}
                              className="inline-flex min-h-9 items-center justify-center rounded-lg border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              Atur Ulang
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <fieldset className="space-y-2">
                <legend className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  Target Platform Publikasi
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {PLATFORM_TABS.map((item) => {
                    const isLocked = lockedPublished.has(item.id);
                    const isChecked =
                      isLocked || selectedPlatforms.includes(item.id);

                    return (
                      <label
                        key={item.id}
                        className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-[background-color,border-color] duration-[140ms] [transition-timing-function:var(--ease-standard)] ${
                          isLocked
                            ? "cursor-not-allowed border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                            : isChecked
                              ? "cursor-pointer border-emerald-500/45 bg-emerald-500/10 text-zinc-100 hover:border-emerald-400/60"
                              : "cursor-pointer border-zinc-800 bg-[#09090B] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={isLocked || submittingAction !== null}
                          onChange={() => handleToggleTargetPlatform(item.id)}
                          className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        />
                        <span className="truncate">
                          {item.label}
                          {isLocked ? " (Terbit)" : ""}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className="space-y-2 rounded-xl border border-zinc-800/90 bg-[#09090B]/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                    <CalendarBlank size={13} weight="bold" aria-hidden="true" />
                    <span>Smart Scheduler (Prime Time WIB)</span>
                  </span>

                  <div className="inline-flex rounded-lg border border-zinc-800 bg-[#121215] p-0.5 text-[11px]">
                    <button
                      type="button"
                      disabled={submittingAction !== null}
                      onClick={() => setScheduleEnabled(false)}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                        !scheduleEnabled
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Terbitkan Sekarang
                    </button>
                    <button
                      type="button"
                      disabled={submittingAction !== null}
                      onClick={() => {
                        setScheduleEnabled(true);
                        if (!scheduleLocalInput && primeTimeSlots[0]) {
                          setScheduleLocalInput(primeTimeSlots[0].localInputValue);
                        }
                      }}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                        scheduleEnabled
                          ? "bg-amber-500/20 text-amber-200"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Jadwalkan
                    </button>
                  </div>
                </div>

                {scheduleEnabled && (
                  <div className="animate-panel-enter space-y-2 border-t border-zinc-800/80 pt-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {primeTimeSlots.map((slot) => {
                        const isPicked = scheduleLocalInput === slot.localInputValue;
                        return (
                          <button
                            key={slot.iso}
                            type="button"
                            disabled={submittingAction !== null}
                            onClick={() => setScheduleLocalInput(slot.localInputValue)}
                            className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                              isPicked
                                ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                                : "border-zinc-800 bg-[#121215] text-zinc-300 hover:border-zinc-700"
                            }`}
                          >
                            {slot.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={`${baseFieldId}-schedule-dt`}
                        className="block text-[11px] text-zinc-400"
                      >
                        Waktu Publikasi (Lokal)
                      </label>
                      <input
                        id={`${baseFieldId}-schedule-dt`}
                        type="datetime-local"
                        value={scheduleLocalInput}
                        disabled={submittingAction !== null}
                        onChange={(e) => setScheduleLocalInput(e.target.value)}
                        className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-3 py-1.5 font-mono text-xs text-zinc-100 focus:border-amber-500/60 focus:outline-none focus:ring-2 focus:ring-amber-400/30 disabled:opacity-60"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-zinc-800/90 bg-[#09090B]/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSubtitleOpen((prev) => !prev)}
                    aria-expanded={subtitleOpen}
                    className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-zinc-200 transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    <TextT size={14} weight="bold" aria-hidden="true" />
                    <span>Edit Subtitle (Live Preview)</span>
                  </button>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {editableSegments.length} segmen
                  </span>
                </div>

                {subtitleOpen && (
                  <div className="animate-panel-enter mt-3 space-y-2.5 border-t border-zinc-800/80 pt-3">
                    {editableSegments.length === 0 ? (
                      <p className="text-[11px] text-zinc-400">
                        Data subtitle belum tersedia untuk klip ini. Gunakan Re-Trim atau render ulang klip untuk menghasilkan segmen subtitle yang dapat diedit.
                      </p>
                    ) : (
                      <>
                        <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                          {editableSegments.map((seg, idx) => (
                            <div
                              key={`${idx}-${seg.start}`}
                              className="flex items-start gap-2"
                            >
                              <button
                                type="button"
                                onClick={() => handleSeekToSegment(seg.start)}
                                title="Lompat ke detik ini"
                                className="mt-1.5 shrink-0 rounded border border-zinc-800 bg-[#121215] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-300 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                              >
                                {formatSecondsToTimestamp(seg.start)}
                              </button>
                              <input
                                type="text"
                                aria-label={`Subtitle segmen ${idx + 1}`}
                                value={seg.words.map((w) => w.word).join(" ")}
                                disabled={submittingAction !== null}
                                onChange={(e) => {
                                  const nextText = e.target.value;
                                  setEditableSegments((prev) =>
                                    prev.map((item, itemIdx) =>
                                      itemIdx === idx
                                        ? updateSegmentText(item, nextText)
                                        : item,
                                    ),
                                  );
                                }}
                                className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                              />
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={handleSaveSubtitle}
                            disabled={
                              submittingAction !== null || !hasSubtitleChanged
                            }
                            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            {submittingAction === "subtitle" ? (
                              <>
                                <SpinnerGap
                                  size={14}
                                  weight="bold"
                                  className="animate-spin"
                                  aria-hidden="true"
                                />
                                <span>Merender Subtitle...</span>
                              </>
                            ) : (
                              <>
                                <TextT size={14} weight="bold" aria-hidden="true" />
                                <span>Simpan &amp; Rerender Subtitle</span>
                              </>
                            )}
                          </button>

                          {hasSubtitleChanged && (
                            <button
                              type="button"
                              onClick={() => setEditableSegments(savedSegments)}
                              disabled={submittingAction !== null}
                              className="inline-flex min-h-9 items-center justify-center rounded-lg border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              Atur Ulang
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {confirmingReject ? (
                <div className="animate-panel-enter space-y-2.5 rounded-xl border border-rose-500/40 bg-rose-950/25 p-3">
                  <p className="text-xs leading-relaxed text-rose-200">
                    Tolak klip ini dan hapus permanen file MP4 dari Cloudflare
                    R2? Tindakan ini tidak dapat dibatalkan.
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={handleConfirmReject}
                      disabled={submittingAction !== null}
                      className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-rose-500/50 bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition-[background-color,transform] duration-[100ms] [transition-timing-function:var(--ease-standard)] hover:bg-rose-500 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                    >
                      {submittingAction === "reject" ? (
                        <>
                          <SpinnerGap
                            size={15}
                            weight="bold"
                            className="animate-spin"
                            aria-hidden="true"
                          />
                          <span>Menghapus MP4...</span>
                        </>
                      ) : (
                        <>
                          <Trash size={15} weight="bold" aria-hidden="true" />
                          <span>Ya, Tolak &amp; Hapus Video</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setConfirmingReject(false)}
                      disabled={submittingAction !== null}
                      className="inline-flex min-h-11 items-center justify-center rounded-xl border border-zinc-700 bg-[#121215] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-[background-color,transform] duration-[100ms] [transition-timing-function:var(--ease-standard)] hover:bg-zinc-800 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      Batal
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={handleApproveAndPublish}
                    disabled={
                      submittingAction !== null ||
                      selectedPlatforms.length === 0 ||
                      isYtTitleTooLong
                    }
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition-[background-color,transform] duration-[100ms] [transition-timing-function:var(--ease-standard)] hover:bg-emerald-400 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                  >
                    {submittingAction === "approve" ? (
                      <>
                        <SpinnerGap
                          size={16}
                          weight="bold"
                          className="animate-spin"
                          aria-hidden="true"
                        />
                        <span>Memicu GitHub Actions...</span>
                      </>
                    ) : isRetryingPartial ? (
                      <>
                        <ArrowsClockwise
                          size={16}
                          weight="bold"
                          aria-hidden="true"
                        />
                        <span>Coba Lagi Platform Gagal</span>
                      </>
                    ) : scheduleEnabled ? (
                      <>
                        <CalendarBlank
                          size={16}
                          weight="bold"
                          aria-hidden="true"
                        />
                        <span>Setujui &amp; Jadwalkan</span>
                      </>
                    ) : (
                      <>
                        <CloudArrowUp
                          size={16}
                          weight="bold"
                          aria-hidden="true"
                        />
                        <span>Setujui &amp; Terbitkan</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActionError(null);
                      setConfirmingReject(true);
                    }}
                    disabled={submittingAction !== null}
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-300 transition-[background-color,border-color,transform] duration-[100ms] [transition-timing-function:var(--ease-standard)] hover:border-rose-500/50 hover:bg-rose-500/20 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                  >
                    <Trash size={15} weight="bold" aria-hidden="true" />
                    <span>Tolak &amp; Hapus</span>
                  </button>
                </div>
              )}
            </>
          ) : currentClip.validation_status === "PUBLISHING" ? (
            <div className="flex items-center gap-2 text-xs text-sky-300">
              <SpinnerGap
                size={15}
                weight="bold"
                className="shrink-0 animate-spin"
                aria-hidden="true"
              />
              <span>
                GitHub Actions sedang mengunggah klip ke platform tujuan.
                Gunakan tombol Segarkan Status di atas untuk memperbarui hasil.
              </span>
            </div>
          ) : null}
        </div>
      )}
    </article>
  );
}
