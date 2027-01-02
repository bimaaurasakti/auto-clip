function padTwo(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatSecondsToTimestamp(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) {
    return "00:00";
  }

  const totalSeconds = Math.floor(sec);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${padTwo(hours)}:${padTwo(minutes)}:${padTwo(seconds)}`;
  }

  return `${padTwo(minutes)}:${padTwo(seconds)}`;
}

export function formatClipDuration(start: number, end: number): string {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return "0s";
  }

  const totalSeconds = Math.max(0, Math.round(end - start));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return remainingSeconds > 0
    ? `${minutes}m ${remainingSeconds}s`
    : `${minutes}m`;
}

export function formatRelativeOrDate(
  isoString: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!isoString || typeof isoString !== "string") {
    return "-";
  }

  const parsed = new Date(isoString);
  const timestamp = parsed.getTime();
  if (Number.isNaN(timestamp)) {
    return "-";
  }

  const diffSeconds = Math.floor((now.getTime() - timestamp) / 1000);
  if (diffSeconds >= 0) {
    if (diffSeconds < 60) {
      return "Baru saja";
    }
    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) {
      return `${diffMinutes} menit lalu`;
    }
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) {
      return `${diffHours} jam lalu`;
    }
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) {
      return `${diffDays} hari lalu`;
    }
  }

  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

import {
  PUBLISH_PLATFORMS,
  type ClipItem,
  type PublishPlatform,
} from "@/lib/types";

export const PLATFORM_LABELS: Record<PublishPlatform, string> = {
  youtube: "YouTube Shorts",
  tiktok: "TikTok",
  instagram: "Instagram Reels",
};

export type PlatformUiPublishState =
  | "PENDING"
  | "PUBLISHING"
  | "SCHEDULED"
  | "PUBLISHED"
  | "FAILED"
  | "SKIPPED";

export interface PlatformPublishSummary {
  platform: PublishPlatform;
  label: string;
  state: PlatformUiPublishState;
  url: string | null;
  error: string | null;
}

function isKnownPlatform(value: string): value is PublishPlatform {
  return (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

export function resolvePlatformPublishSummaries(
  clip: Pick<
    ClipItem,
    "target_platforms" | "publish_results" | "validation_status"
  >,
): PlatformPublishSummary[] {
  const normalizedTargets = clip.target_platforms
    .map((p) => p.trim().toLowerCase())
    .filter(isKnownPlatform);
  const targets: PublishPlatform[] =
    normalizedTargets.length > 0 ? normalizedTargets : [...PUBLISH_PLATFORMS];
  const rawResults = clip.publish_results ?? {};

  return targets.map((platform) => {
    const rawEntry = rawResults[platform];
    const entry =
      rawEntry && typeof rawEntry === "object" && !Array.isArray(rawEntry)
        ? (rawEntry as Record<string, unknown>)
        : null;

    const rawStatus =
      entry && typeof entry.status === "string"
        ? entry.status.trim().toUpperCase()
        : "";
    const url =
      entry && typeof entry.url === "string" && entry.url.trim().length > 0
        ? entry.url.trim()
        : null;
    const error =
      entry && typeof entry.error === "string" && entry.error.trim().length > 0
        ? entry.error.trim()
        : null;

    if (rawStatus === "PUBLISHED") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "PUBLISHED",
        url,
        error: null,
      };
    }

    if (rawStatus === "SCHEDULED") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "SCHEDULED",
        url: null,
        error: null,
      };
    }

    if (rawStatus === "PROCESSING") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "PUBLISHING",
        url: null,
        error: null,
      };
    }

    if (clip.validation_status === "PUBLISHING") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "PUBLISHING",
        url: null,
        error: null,
      };
    }

    if (rawStatus === "FAILED") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "FAILED",
        url,
        error,
      };
    }

    if (rawStatus === "SKIPPED") {
      return {
        platform,
        label: PLATFORM_LABELS[platform],
        state: "SKIPPED",
        url,
        error,
      };
    }

    return {
      platform,
      label: PLATFORM_LABELS[platform],
      state: "PENDING",
      url: null,
      error: null,
    };
  });
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0";
  }
  const n = Math.floor(value);
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)} jt`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)} rb`;
  }
  return String(n);
}

export function formatScheduledDateTime(
  isoString: string | null | undefined,
): string {
  if (!isoString || typeof isoString !== "string") {
    return "-";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return "-";
  }
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
    hour12: false,
  }).format(parsed) + " WIB";
}

/**
 * Return the next daily auto-clipper cron instant (00:00:00 UTC / 07:00 WIB).
 */
export function getNextDailyClipRun(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  );
}

/**
 * Format remaining milliseconds between nowMs and targetMs as HH:MM:SS.
 */
export function formatCountdownDuration(targetMs: number, nowMs: number): string {
  const diffMs = targetMs - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return "00:00:00";
  }

  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return `${padTwo(hours)}:${padTwo(minutes)}:${padTwo(seconds)}`;
}
