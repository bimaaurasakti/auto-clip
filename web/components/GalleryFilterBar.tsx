"use client";

import Link from "next/link";
import type { ClipValidationStatus } from "@/lib/types";

export type GalleryStatusFilter = "ALL" | ClipValidationStatus;

interface GalleryFilterBarProps {
  activeStatus: GalleryStatusFilter;
}

const FILTER_OPTIONS: { value: GalleryStatusFilter; label: string }[] = [
  { value: "ALL", label: "Semua" },
  { value: "PENDING_REVIEW", label: "Perlu Review" },
  { value: "PUBLISHING", label: "Menerbitkan" },
  { value: "PARTIAL_FAILED", label: "Sebagian Gagal" },
  { value: "PUBLISHED", label: "Terbit" },
  { value: "REJECTED", label: "Ditolak" },
];

export function GalleryFilterBar({ activeStatus }: GalleryFilterBarProps) {
  return (
    <nav
      aria-label="Filter status klip"
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-800 bg-[#121215] p-1.5"
    >
      {FILTER_OPTIONS.map((option) => {
        const isActive = activeStatus === option.value;
        const href =
          option.value === "ALL"
            ? "/gallery"
            : `/gallery?status=${option.value}`;

        return (
          <Link
            key={option.value}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={`inline-flex min-h-9 items-center rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
              isActive
                ? "border border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                : "border border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            }`}
          >
            {option.label}
          </Link>
        );
      })}
    </nav>
  );
}
