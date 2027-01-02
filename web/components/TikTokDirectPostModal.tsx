"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowsClockwise,
  CheckCircle,
  Clock,
  CloudArrowUp,
  Info,
  LinkSimple,
  SpinnerGap,
  WarningCircle,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { TikTokPrivacySelect } from "@/components/TikTokPrivacySelect";
import { formatClipDuration, formatSecondsToTimestamp } from "@/lib/format";
import {
  TIKTOK_BRANDED_CONTENT_POLICY_URL,
  TIKTOK_BRANDED_PRIVATE_TOOLTIP,
  TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP,
  TIKTOK_MUSIC_USAGE_URL,
  TIKTOK_PROCESSING_NOTICE,
} from "@/lib/tiktok";
import type {
  ClipItem,
  TikTokCreatorInfo,
  TikTokPostSettings,
  TikTokPrivacyLevel,
} from "@/lib/types";

export interface TikTokModalResultPayload {
  title: string;
  settings: TikTokPostSettings;
  publishedImmediately: boolean;
  publishId?: string;
  updatedClip?: ClipItem;
}

interface TikTokDirectPostModalProps {
  open: boolean;
  mode: "direct_now" | "configure_schedule";
  clip: ClipItem;
  initialTitle: string;
  onClose: () => void;
  onCompleted: (result: TikTokModalResultPayload) => void;
}

type LivePublishStage =
  | "idle"
  | "submitting"
  | "processing"
  | "published"
  | "failed";

const TIKTOK_TITLE_MAX_LENGTH = 2200;
const STATUS_POLL_INTERVAL_MS = 4000;

function formatMaxDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "-";
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function TikTokDirectPostModal({
  open,
  mode,
  clip,
  initialTitle,
  onClose,
  onCompleted,
}: TikTokDirectPostModalProps) {
  const headingId = useId();
  const titleInputId = useId();

  // Point 1: Creator info fetched live when modal opens
  const [creatorLoading, setCreatorLoading] = useState(false);
  const [creatorConnected, setCreatorConnected] = useState(true);
  const [creatorError, setCreatorError] = useState<string | null>(null);
  const [creatorInfo, setCreatorInfo] = useState<TikTokCreatorInfo | null>(
    null,
  );

  // Point 2: Metadata (NO default privacy, ALL interactions unchecked by default)
  const [title, setTitle] = useState(initialTitle);
  const [privacyLevel, setPrivacyLevel] = useState<TikTokPrivacyLevel | "">("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);

  // Point 3: Commercial Content Disclosure (OFF by default)
  const [commercialEnabled, setCommercialEnabled] = useState(false);
  const [brandOrganic, setBrandOrganic] = useState(false);
  const [brandContent, setBrandContent] = useState(false);
  const [hoverPublishTip, setHoverPublishTip] = useState(false);
  const [hoverBrandedTip, setHoverBrandedTip] = useState(false);

  // Point 1c: Duration from clip bounds or video metadata
  const [measuredDurationSec, setMeasuredDurationSec] = useState<number | null>(
    null,
  );

  // Point 5: Live submission & status polling
  const [stage, setStage] = useState<LivePublishStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [processingNotice, setProcessingNotice] = useState<string | null>(null);
  const [publishId, setPublishId] = useState<string | null>(null);
  const [liveStatusLabel, setLiveStatusLabel] = useState<string | null>(null);
  const [liveFailReason, setLiveFailReason] = useState<string | null>(null);
  const [latestClip, setLatestClip] = useState<ClipItem | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadCreatorInfo = useCallback(async () => {
    setCreatorLoading(true);
    setCreatorError(null);
    try {
      const res = await fetch("/api/tiktok/creator-info", {
        method: "GET",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        connected?: boolean;
        creatorInfo?: TikTokCreatorInfo;
        error?: string;
      };
      if (!res.ok) {
        setCreatorConnected(data.connected !== false);
        setCreatorInfo(null);
        setCreatorError(
          data.error ?? "Failed to load TikTok creator information.",
        );
        return;
      }
      if (!data.connected || !data.creatorInfo) {
        setCreatorConnected(false);
        setCreatorInfo(null);
        setCreatorError(
          data.error ??
            "TikTok account is not connected yet. Connect your account in Settings first.",
        );
        return;
      }
      setCreatorConnected(true);
      setCreatorInfo(data.creatorInfo);
      // Enforce disabled interactions immediately
      if (data.creatorInfo.comment_disabled) setAllowComment(false);
      if (data.creatorInfo.duet_disabled) setAllowDuet(false);
      if (data.creatorInfo.stitch_disabled) setAllowStitch(false);
    } catch {
      setCreatorError("Network error while querying TikTok creator info.");
    } finally {
      setCreatorLoading(false);
    }
  }, []);

  // Reset form strictly per TikTok Guidelines every time modal opens
  useEffect(() => {
    unmountedRef.current = false;
    if (!open) {
      clearPollTimer();
      return;
    }

    setTitle(initialTitle);
    setPrivacyLevel("");
    setAllowComment(false);
    setAllowDuet(false);
    setAllowStitch(false);
    setCommercialEnabled(false);
    setBrandOrganic(false);
    setBrandContent(false);
    setHoverPublishTip(false);
    setHoverBrandedTip(false);
    setMeasuredDurationSec(null);
    setStage("idle");
    setSubmitError(null);
    setProcessingNotice(null);
    setPublishId(null);
    setLiveStatusLabel(null);
    setLiveFailReason(null);
    setLatestClip(null);

    void loadCreatorInfo();

    return () => {
      unmountedRef.current = true;
      clearPollTimer();
    };
  }, [open, initialTitle, loadCreatorInfo, clearPollTimer]);

  // Escape to close modal when not mid-submit
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && stage !== "submitting") {
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, stage, onClose]);

  const pollPublishStatus = useCallback(
    async (targetPublishId: string, builtSettings: TikTokPostSettings) => {
      if (unmountedRef.current) return;
      try {
        const res = await fetch("/api/tiktok/publish-status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clipId: clip.id,
            publishId: targetPublishId,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          status?: string;
          failReason?: string | null;
          item?: ClipItem | null;
          error?: string;
        };

        if (unmountedRef.current) return;

        if (!res.ok) {
          setLiveStatusLabel("Checking TikTok status...");
          pollTimerRef.current = setTimeout(() => {
            void pollPublishStatus(targetPublishId, builtSettings);
          }, STATUS_POLL_INTERVAL_MS);
          return;
        }

        if (data.item) {
          setLatestClip(data.item);
        }

        const statusUpper = String(data.status ?? "").toUpperCase();
        if (
          statusUpper === "PUBLISH_COMPLETE" ||
          statusUpper === "SEND_TO_USER_INBOX"
        ) {
          setStage("published");
          setLiveStatusLabel(
            statusUpper === "PUBLISH_COMPLETE"
              ? "Published on TikTok"
              : "Delivered to TikTok Inbox",
          );
          onCompleted({
            title: title.trim(),
            settings: builtSettings,
            publishedImmediately: true,
            publishId: targetPublishId,
            updatedClip: data.item ?? undefined,
          });
          return;
        }

        if (statusUpper === "FAILED") {
          setStage("failed");
          setLiveStatusLabel("TikTok publishing failed");
          setLiveFailReason(data.failReason || "TikTok rejected the upload.");
          return;
        }

        setLiveStatusLabel(
          statusUpper === "PROCESSING_DOWNLOAD"
            ? "TikTok is downloading your video..."
            : statusUpper === "PROCESSING_UPLOAD"
              ? "TikTok is processing your upload..."
              : `TikTok status: ${statusUpper || "PROCESSING"}`,
        );

        pollTimerRef.current = setTimeout(() => {
          void pollPublishStatus(targetPublishId, builtSettings);
        }, STATUS_POLL_INTERVAL_MS);
      } catch {
        if (unmountedRef.current) return;
        pollTimerRef.current = setTimeout(() => {
          void pollPublishStatus(targetPublishId, builtSettings);
        }, STATUS_POLL_INTERVAL_MS);
      }
    },
    [clip.id, onCompleted, title],
  );

  if (!open) {
    return null;
  }

  const clipDurationSec =
    measuredDurationSec !== null && measuredDurationSec > 0
      ? measuredDurationSec
      : Math.max(0, clip.end_time - clip.start_time);

  const maxAllowedDuration = creatorInfo?.max_video_post_duration_sec ?? 0;
  const isDurationExceeded =
    Boolean(creatorInfo) &&
    maxAllowedDuration > 0 &&
    clipDurationSec > maxAllowedDuration;

  const isCreatorBlocked = Boolean(creatorInfo && !creatorInfo.can_post);
  const isCommercialMissingChoice =
    commercialEnabled && !brandOrganic && !brandContent;
  const isBrandedDisabledByPrivate = privacyLevel === "SELF_ONLY";
  const isBrandedPrivateConflict =
    commercialEnabled && brandContent && privacyLevel === "SELF_ONLY";
  const isTitleTooLong = title.trim().length > TIKTOK_TITLE_MAX_LENGTH;

  // Point 3a dynamic label prompt
  const commercialLabelPrompt = !commercialEnabled
    ? null
    : brandContent
      ? "Your video will be labeled as 'Paid partnership'"
      : brandOrganic
        ? "Your video will be labeled as 'Promotional content'"
        : null;

  // Point 4 dynamic consent declaration
  const requiresBrandedPolicy = commercialEnabled && brandContent;

  const canSubmit =
    !creatorLoading &&
    creatorConnected &&
    Boolean(creatorInfo) &&
    !isCreatorBlocked &&
    !isDurationExceeded &&
    Boolean(privacyLevel) &&
    !isCommercialMissingChoice &&
    !isBrandedPrivateConflict &&
    !isTitleTooLong &&
    stage === "idle";

  async function handleSubmit() {
    if (!canSubmit || !creatorInfo || !privacyLevel) {
      return;
    }

    setSubmitError(null);

    const builtSettings: TikTokPostSettings = {
      privacy_level: privacyLevel,
      disable_comment: creatorInfo.comment_disabled ? true : !allowComment,
      disable_duet: creatorInfo.duet_disabled ? true : !allowDuet,
      disable_stitch: creatorInfo.stitch_disabled ? true : !allowStitch,
      brand_organic_toggle: commercialEnabled && brandOrganic,
      brand_content_toggle: commercialEnabled && brandContent,
      creator_nickname: creatorInfo.creator_nickname,
      creator_username: creatorInfo.creator_username,
      consent_accepted_at: new Date().toISOString(),
      consent_policy_version: requiresBrandedPolicy
        ? "branded_and_music"
        : "music_only",
    };

    if (mode === "configure_schedule") {
      onCompleted({
        title: title.trim(),
        settings: builtSettings,
        publishedImmediately: false,
      });
      return;
    }

    setStage("submitting");
    try {
      const res = await fetch("/api/tiktok/direct-post", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clipId: clip.id,
          title: title.trim(),
          privacyLevel,
          allowComment,
          allowDuet,
          allowStitch,
          commercialContentEnabled: commercialEnabled,
          brandOrganic,
          brandContent,
          consentAccepted: true,
          videoDurationSec: clipDurationSec,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        publishId?: string;
        processingNotice?: string;
        item?: ClipItem;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.publishId) {
        setStage("idle");
        setSubmitError(
          data.error ?? "Failed to submit video to TikTok Direct Post API.",
        );
        return;
      }

      setPublishId(data.publishId);
      setProcessingNotice(data.processingNotice ?? TIKTOK_PROCESSING_NOTICE);
      if (data.item) {
        setLatestClip(data.item);
      }
      setStage("processing");
      setLiveStatusLabel("Submitted — waiting for TikTok processing...");

      pollTimerRef.current = setTimeout(() => {
        void pollPublishStatus(data.publishId!, builtSettings);
      }, STATUS_POLL_INTERVAL_MS);
    } catch {
      setStage("idle");
      setSubmitError("Network error while submitting video to TikTok.");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
    >
      <div className="animate-panel-enter flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#121215] shadow-2xl shadow-black/80">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 border-b border-zinc-800 bg-[#09090B] px-5 py-4">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wider text-emerald-400">
              TikTok Direct Post
            </p>
            <h2
              id={headingId}
              className="mt-0.5 text-base font-semibold tracking-tight text-zinc-50 sm:text-lg"
            >
              {mode === "configure_schedule"
                ? "Configure TikTok Post Settings"
                : "Post to TikTok"}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={stage === "submitting"}
            aria-label="Close Post to TikTok modal"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-[#121215] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left Column: Video Preview (Point 5a) */}
          <div className="space-y-3 lg:col-span-5">
            <div className="overflow-hidden rounded-xl border border-zinc-800 bg-black">
              <div className="relative mx-auto aspect-[9/16] max-h-[460px] w-full bg-black">
                <video
                  src={clip.video_url}
                  poster={clip.thumbnail_url ?? undefined}
                  controls
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) {
                      setMeasuredDurationSec(dur);
                    }
                  }}
                  className="h-full w-full object-contain"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-[#09090B] px-3.5 py-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-mono text-zinc-300">
                <Clock size={14} className="text-emerald-400" aria-hidden="true" />
                <span>
                  Duration: {formatClipDuration(0, clipDurationSec)} (
                  {formatSecondsToTimestamp(clip.start_time)}–
                  {formatSecondsToTimestamp(clip.end_time)})
                </span>
              </span>
              {maxAllowedDuration > 0 && (
                <span
                  className={`font-mono text-[11px] ${
                    isDurationExceeded ? "font-semibold text-rose-400" : "text-zinc-400"
                  }`}
                >
                  Limit: {formatMaxDuration(maxAllowedDuration)}
                </span>
              )}
            </div>
          </div>

          {/* Right Column: Points 1–5 Compliance Controls */}
          <div className="space-y-5 lg:col-span-7">
            {/* Point 1a: Creator Info Banner */}
            <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  Posting to TikTok Account
                </span>
                <button
                  type="button"
                  onClick={() => void loadCreatorInfo()}
                  disabled={creatorLoading || stage !== "idle"}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <ArrowsClockwise
                    size={12}
                    className={creatorLoading ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  <span>Refresh</span>
                </button>
              </div>

              {creatorLoading ? (
                <div className="mt-3 flex items-center gap-2.5 text-xs text-zinc-400">
                  <SpinnerGap
                    size={16}
                    className="animate-spin text-emerald-400"
                    aria-hidden="true"
                  />
                  <span>Fetching latest TikTok creator info...</span>
                </div>
              ) : creatorInfo ? (
                <div className="mt-3 flex items-center gap-3">
                  {creatorInfo.creator_avatar_url ? (
                    <img
                      src={creatorInfo.creator_avatar_url}
                      alt={creatorInfo.creator_nickname}
                      width={40}
                      height={40}
                      className="h-10 w-10 rounded-full border border-zinc-700 object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-sm font-semibold text-emerald-300">
                      {creatorInfo.creator_nickname.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-zinc-50">
                      {creatorInfo.creator_nickname}
                    </p>
                    {creatorInfo.creator_username && (
                      <p className="truncate font-mono text-xs text-zinc-400">
                        @{creatorInfo.creator_username}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-3 space-y-2.5">
                  <p className="text-xs text-rose-300">
                    {creatorError ?? "Could not retrieve TikTok creator info."}
                  </p>
                  {!creatorConnected && (
                    <Link
                      href="/settings/tiktok"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25"
                    >
                      <LinkSimple size={14} weight="bold" aria-hidden="true" />
                      <span>Connect TikTok Account</span>
                    </Link>
                  )}
                </div>
              )}
            </div>

            {/* Point 1b: Posting Cap Restriction */}
            {isCreatorBlocked && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-200"
              >
                <WarningCircle
                  size={16}
                  weight="bold"
                  className="mt-0.5 shrink-0 text-rose-400"
                  aria-hidden="true"
                />
                <span>
                  {creatorInfo?.cannot_post_reason ||
                    "You cannot make more posts to TikTok at this moment. Please try again later."}
                </span>
              </div>
            )}

            {/* Point 1c: Duration Exceeds Limit */}
            {isDurationExceeded && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-200"
              >
                <WarningCircle
                  size={16}
                  weight="bold"
                  className="mt-0.5 shrink-0 text-rose-400"
                  aria-hidden="true"
                />
                <span>
                  Video duration ({Math.round(clipDurationSec)}s) exceeds your
                  TikTok account limit ({maxAllowedDuration}s). Please trim the
                  clip before posting.
                </span>
              </div>
            )}

            {/* Live Post Submission Status Panel (Point 5d & 5e) */}
            {stage !== "idle" ? (
              <div className="space-y-4 rounded-xl border border-zinc-800 bg-[#09090B] p-4">
                {processingNotice && (
                  <div
                    role="status"
                    className="flex items-start gap-2.5 rounded-xl border border-sky-500/35 bg-sky-500/10 px-3.5 py-3 text-xs leading-relaxed text-sky-200"
                  >
                    <Info
                      size={16}
                      weight="bold"
                      className="mt-0.5 shrink-0 text-sky-400"
                      aria-hidden="true"
                    />
                    <span>{processingNotice}</span>
                  </div>
                )}

                <div className="flex items-center gap-3">
                  {stage === "submitting" || stage === "processing" ? (
                    <SpinnerGap
                      size={20}
                      weight="bold"
                      className="shrink-0 animate-spin text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : stage === "published" ? (
                    <CheckCircle
                      size={20}
                      weight="fill"
                      className="shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      size={20}
                      weight="fill"
                      className="shrink-0 text-rose-400"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-zinc-100">
                      {stage === "submitting"
                        ? "Submitting video to TikTok..."
                        : liveStatusLabel || "Processing on TikTok..."}
                    </p>
                    {publishId && (
                      <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
                        Publish ID: {publishId}
                      </p>
                    )}
                    {liveFailReason && (
                      <p className="mt-1 text-xs text-rose-300">
                        {liveFailReason}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  {stage === "failed" && (
                    <button
                      type="button"
                      onClick={() => {
                        setStage("idle");
                        setLiveFailReason(null);
                      }}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
                    >
                      <span>Edit &amp; Retry</span>
                    </button>
                  )}

                  {stage !== "submitting" && (
                    <button
                      type="button"
                      onClick={() => {
                        if (latestClip && stage === "processing") {
                          // Allow user to close while TikTok continues processing
                          onClose();
                        } else {
                          onClose();
                        }
                      }}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400"
                    >
                      <span>{stage === "published" ? "Done" : "Close"}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                {/* Point 2a & 5b: Editable Title / Caption */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={titleInputId}
                      className="text-xs font-medium text-zinc-200"
                    >
                      Title / Caption
                    </label>
                    <span
                      className={`font-mono text-[11px] ${
                        isTitleTooLong
                          ? "font-semibold text-rose-400"
                          : "text-zinc-400"
                      }`}
                    >
                      {title.trim().length}/{TIKTOK_TITLE_MAX_LENGTH}
                    </span>
                  </div>
                  <textarea
                    id={titleInputId}
                    rows={3}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Write your TikTok caption and #hashtags..."
                    className="w-full resize-y rounded-xl border border-zinc-800 bg-[#09090B] px-3.5 py-2.5 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
                  />
                </div>

                {/* Point 2b & 3b: Privacy Level Dropdown (No default value!) */}
                <TikTokPrivacySelect
                  options={creatorInfo?.privacy_level_options ?? []}
                  value={privacyLevel}
                  onChange={(nextPrivacy) => {
                    setPrivacyLevel(nextPrivacy);
                    if (nextPrivacy === "SELF_ONLY" && brandContent) {
                      setBrandContent(false);
                    }
                  }}
                  brandedContentChecked={commercialEnabled && brandContent}
                  disabled={!creatorInfo || isCreatorBlocked}
                />

                {/* Point 2c: Interaction Ability Checkboxes (Unchecked by default; disabled if creator disabled) */}
                <fieldset className="space-y-2.5 rounded-xl border border-zinc-800 bg-[#09090B] p-3.5">
                  <legend className="px-1 text-xs font-medium text-zinc-200">
                    Allow users to
                  </legend>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        {
                          key: "comment",
                          label: "Comment",
                          checked: allowComment,
                          disabledByCreator: Boolean(
                            creatorInfo?.comment_disabled,
                          ),
                          onToggle: setAllowComment,
                        },
                        {
                          key: "duet",
                          label: "Duet",
                          checked: allowDuet,
                          disabledByCreator: Boolean(
                            creatorInfo?.duet_disabled,
                          ),
                          onToggle: setAllowDuet,
                        },
                        {
                          key: "stitch",
                          label: "Stitch",
                          checked: allowStitch,
                          disabledByCreator: Boolean(
                            creatorInfo?.stitch_disabled,
                          ),
                          onToggle: setAllowStitch,
                        },
                      ] as const
                    ).map((item) => {
                      const isDisabled =
                        !creatorInfo ||
                        isCreatorBlocked ||
                        item.disabledByCreator;
                      return (
                        <label
                          key={item.key}
                          className={`flex min-h-11 flex-col justify-center rounded-xl border px-3 py-2 text-xs transition-colors ${
                            isDisabled
                              ? "cursor-not-allowed border-zinc-800/70 bg-zinc-900/40 text-zinc-500 opacity-60"
                              : item.checked
                                ? "cursor-pointer border-emerald-500/45 bg-emerald-500/10 text-zinc-100"
                                : "cursor-pointer border-zinc-800 bg-[#121215] text-zinc-300 hover:border-zinc-700"
                          }`}
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <input
                              type="checkbox"
                              checked={isDisabled ? false : item.checked}
                              disabled={isDisabled}
                              onChange={(e) => item.onToggle(e.target.checked)}
                              className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            />
                            <span>{item.label}</span>
                          </span>
                          {item.disabledByCreator && (
                            <span className="mt-0.5 pl-6 text-[10px] text-zinc-500">
                              Disabled in TikTok settings
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {/* Point 3a & 3b: Commercial Content Disclosure */}
                <div className="space-y-3 rounded-xl border border-zinc-800 bg-[#09090B] p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-100">
                        Disclose video content
                      </p>
                      <p className="text-[11px] leading-relaxed text-zinc-400">
                        Indicate whether this content promotes yourself, a
                        brand, product or service.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={commercialEnabled}
                      aria-label="Disclose video content"
                      disabled={!creatorInfo || isCreatorBlocked}
                      onClick={() => {
                        setCommercialEnabled((prev) => {
                          const next = !prev;
                          if (!next) {
                            setBrandOrganic(false);
                            setBrandContent(false);
                          }
                          return next;
                        });
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-40 ${
                        commercialEnabled
                          ? "border-emerald-400/50 bg-emerald-500"
                          : "border-zinc-700 bg-zinc-800"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                          commercialEnabled ? "translate-x-5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  {commercialEnabled && (
                    <div className="animate-panel-enter space-y-2.5 border-t border-zinc-800 pt-3">
                      <label
                        className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                          brandOrganic
                            ? "border-emerald-500/45 bg-emerald-500/10"
                            : "border-zinc-800 bg-[#121215] hover:border-zinc-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={brandOrganic}
                          onChange={(e) => setBrandOrganic(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        />
                        <span className="space-y-0.5">
                          <span className="block font-medium text-zinc-100">
                            Your brand
                          </span>
                          <span className="block text-[11px] leading-relaxed text-zinc-400">
                            You are promoting yourself or your own business.
                            This content will be classified as Brand Organic.
                          </span>
                        </span>
                      </label>

                      <div
                        className="relative"
                        onMouseEnter={() => {
                          if (isBrandedDisabledByPrivate) {
                            setHoverBrandedTip(true);
                          }
                        }}
                        onMouseLeave={() => setHoverBrandedTip(false)}
                      >
                        <label
                          title={
                            isBrandedDisabledByPrivate
                              ? TIKTOK_BRANDED_PRIVATE_TOOLTIP
                              : undefined
                          }
                          className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                            isBrandedDisabledByPrivate
                              ? "cursor-not-allowed border-zinc-800/70 bg-zinc-900/40 opacity-60"
                              : brandContent
                                ? "cursor-pointer border-emerald-500/45 bg-emerald-500/10"
                                : "cursor-pointer border-zinc-800 bg-[#121215] hover:border-zinc-700"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={
                              isBrandedDisabledByPrivate ? false : brandContent
                            }
                            disabled={isBrandedDisabledByPrivate}
                            onChange={(e) => setBrandContent(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          />
                          <span className="space-y-0.5">
                            <span className="block font-medium text-zinc-100">
                              Branded content
                            </span>
                            <span className="block text-[11px] leading-relaxed text-zinc-400">
                              You are promoting another brand or a third party.
                              This content will be classified as Branded
                              Content.
                            </span>
                            {isBrandedDisabledByPrivate && (
                              <span className="block pt-1 text-[11px] font-medium text-amber-300">
                                {TIKTOK_BRANDED_PRIVATE_TOOLTIP}
                              </span>
                            )}
                          </span>
                        </label>

                        {isBrandedDisabledByPrivate && hoverBrandedTip && (
                          <div
                            role="tooltip"
                            className="pointer-events-none absolute -top-10 left-2 right-2 z-30 rounded-lg border border-amber-500/40 bg-[#09090B] px-3 py-1.5 text-[11px] font-medium text-amber-200 shadow-xl"
                          >
                            {TIKTOK_BRANDED_PRIVATE_TOOLTIP}
                          </div>
                        )}
                      </div>

                      {commercialLabelPrompt && (
                        <div className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                          <Info
                            size={15}
                            weight="bold"
                            className="shrink-0 text-sky-400"
                            aria-hidden="true"
                          />
                          <span>{commercialLabelPrompt}</span>
                        </div>
                      )}

                      {isCommercialMissingChoice && (
                        <p className="text-[11px] font-medium text-amber-300">
                          {TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Submit Error Banner */}
                {submitError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                  >
                    <WarningCircle
                      size={16}
                      weight="bold"
                      className="mt-0.5 shrink-0 text-rose-400"
                      aria-hidden="true"
                    />
                    <span>{submitError}</span>
                  </div>
                )}

                {/* Point 2 Note & Point 4: Dynamic Consent Declaration */}
                <div className="rounded-xl border border-zinc-800/90 bg-[#09090B]/90 px-3.5 py-3 text-xs leading-relaxed text-zinc-300">
                  {requiresBrandedPolicy ? (
                    <p>
                      By posting, you agree to TikTok&apos;s{" "}
                      <a
                        href={TIKTOK_BRANDED_CONTENT_POLICY_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-200"
                      >
                        Branded Content Policy
                      </a>{" "}
                      and{" "}
                      <a
                        href={TIKTOK_MUSIC_USAGE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-200"
                      >
                        Music Usage Confirmation
                      </a>
                      .
                    </p>
                  ) : (
                    <p>
                      By posting, you agree to TikTok&apos;s{" "}
                      <a
                        href={TIKTOK_MUSIC_USAGE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-200"
                      >
                        Music Usage Confirmation
                      </a>
                      .
                    </p>
                  )}
                </div>

                {/* Modal Footer Actions */}
                <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-end">
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-zinc-700 bg-[#09090B] px-4 py-2 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    Cancel
                  </button>

                  {/* Point 3a Hover Tooltip Wrapper on Disabled Publish Button */}
                  <div
                    className="relative"
                    onMouseEnter={() => {
                      if (isCommercialMissingChoice) {
                        setHoverPublishTip(true);
                      }
                    }}
                    onMouseLeave={() => setHoverPublishTip(false)}
                  >
                    {isCommercialMissingChoice && hoverPublishTip && (
                      <div
                        role="tooltip"
                        className="pointer-events-none absolute -top-12 right-0 z-40 w-72 rounded-lg border border-amber-500/40 bg-[#09090B] px-3 py-2 text-[11px] font-medium text-amber-200 shadow-xl"
                      >
                        {TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={!canSubmit}
                      onClick={() => void handleSubmit()}
                      title={
                        isCommercialMissingChoice
                          ? TIKTOK_COMMERCIAL_REQUIRED_TOOLTIP
                          : !privacyLevel
                            ? "Please select a privacy level first."
                            : undefined
                      }
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 transition-[background-color,transform] duration-[100ms] hover:bg-emerald-400 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                    >
                      <CloudArrowUp
                        size={16}
                        weight="bold"
                        aria-hidden="true"
                      />
                      <span>
                        {mode === "configure_schedule"
                          ? "Save TikTok Settings & Schedule"
                          : "Post to TikTok"}
                      </span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
