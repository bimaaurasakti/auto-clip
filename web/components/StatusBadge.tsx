"use client";

import type { ComponentType } from "react";
import {
  CheckCircle,
  Clock,
  CloudArrowUp,
  HourglassMedium,
  Prohibit,
  SkipForward,
  SpinnerGap,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import type { ClipValidationStatus, QueueStatus } from "@/lib/types";

export type AnyStatus = QueueStatus | ClipValidationStatus;

interface StatusMeta {
  label: string;
  classes: string;
  icon: ComponentType<{ size?: number; weight?: "regular" | "bold" | "fill"; className?: string; "aria-hidden"?: boolean }>;
  spin?: boolean;
}

const STATUS_META: Record<AnyStatus, StatusMeta> = {
  QUEUED: {
    label: "Menunggu",
    classes: "border-zinc-700 bg-zinc-800/80 text-zinc-200",
    icon: Clock,
  },
  PROCESSING: {
    label: "Diproses",
    classes: "border-sky-500/40 bg-sky-500/15 text-sky-300",
    icon: SpinnerGap,
    spin: true,
  },
  COMPLETED: {
    label: "Selesai",
    classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    icon: CheckCircle,
  },
  SKIPPED: {
    label: "Dilewati",
    classes: "border-zinc-600/70 bg-zinc-800/80 text-zinc-300",
    icon: SkipForward,
  },
  RETRY_TOMORROW: {
    label: "Coba Besok",
    classes: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    icon: HourglassMedium,
  },
  FAILED: {
    label: "Gagal",
    classes: "border-rose-500/40 bg-rose-500/15 text-rose-300",
    icon: XCircle,
  },
  PENDING_REVIEW: {
    label: "Perlu Review",
    classes: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    icon: HourglassMedium,
  },
  PUBLISHING: {
    label: "Menerbitkan",
    classes: "border-sky-500/40 bg-sky-500/15 text-sky-300",
    icon: CloudArrowUp,
  },
  PARTIAL_FAILED: {
    label: "Sebagian Gagal",
    classes: "border-orange-500/40 bg-orange-500/15 text-orange-300",
    icon: WarningCircle,
  },
  PUBLISHED: {
    label: "Terbit",
    classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    icon: CheckCircle,
  },
  REJECTED: {
    label: "Ditolak",
    classes: "border-zinc-700 bg-zinc-800/70 text-zinc-400",
    icon: Prohibit,
  },
};

export function StatusBadge({ status }: { status: AnyStatus }) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide ${meta.classes}`}
    >
      <Icon
        size={13}
        weight="bold"
        aria-hidden={true}
        className={meta.spin ? "animate-spin" : undefined}
      />
      <span>{meta.label}</span>
    </span>
  );
}
