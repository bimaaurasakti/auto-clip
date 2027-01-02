"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CaretDown, Check, Lock } from "@phosphor-icons/react";
import {
  TIKTOK_BRANDED_PRIVATE_TOOLTIP,
  TIKTOK_PRIVACY_LABELS,
} from "@/lib/tiktok";
import type { TikTokPrivacyLevel } from "@/lib/types";

interface TikTokPrivacySelectProps {
  options: TikTokPrivacyLevel[];
  value: TikTokPrivacyLevel | "";
  onChange: (value: TikTokPrivacyLevel) => void;
  brandedContentChecked: boolean;
  disabled?: boolean;
}

export function TikTokPrivacySelect({
  options,
  value,
  onChange,
  brandedContentChecked,
  disabled = false,
}: TikTokPrivacySelectProps) {
  const [open, setOpen] = useState(false);
  const [hoveredDisabledOption, setHoveredDisabledOption] =
    useState<TikTokPrivacyLevel | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();
  const labelId = useId();

  useEffect(() => {
    if (!open) return;

    function handleOutsideClick(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
        setHoveredDisabledOption(null);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setHoveredDisabledOption(null);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const selectedLabel = value ? TIKTOK_PRIVACY_LABELS[value] : "";

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <label
        id={labelId}
        className="block text-xs font-medium text-zinc-200"
      >
        Who can view this video <span className="text-rose-400">*</span>
      </label>

      <button
        type="button"
        role="combobox"
        aria-labelledby={labelId}
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        disabled={disabled || options.length === 0}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors duration-[140ms] [transition-timing-function:var(--ease-standard)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 ${
          open
            ? "border-emerald-500/60 bg-[#09090B] text-zinc-100"
            : value
              ? "border-zinc-700 bg-[#09090B] text-zinc-100 hover:border-zinc-600"
              : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:border-zinc-700"
        }`}
      >
        <span className="truncate">
          {selectedLabel || "Select privacy level..."}
        </span>
        <CaretDown
          size={15}
          weight="bold"
          aria-hidden="true"
          className={`shrink-0 text-zinc-400 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-labelledby={labelId}
          className="animate-panel-enter absolute left-0 right-0 z-30 mt-1.5 overflow-visible rounded-xl border border-zinc-700 bg-[#121215] p-1.5 shadow-2xl shadow-black/70"
        >
          {options.map((option) => {
            const isSelected = value === option;
            const isPrivateLockedByBranded =
              brandedContentChecked && option === "SELF_ONLY";
            const showTooltip =
              isPrivateLockedByBranded && hoveredDisabledOption === option;

            return (
              <li
                key={option}
                role="option"
                aria-selected={isSelected}
                aria-disabled={isPrivateLockedByBranded}
                onMouseEnter={() => {
                  if (isPrivateLockedByBranded) {
                    setHoveredDisabledOption(option);
                  }
                }}
                onMouseLeave={() => {
                  if (hoveredDisabledOption === option) {
                    setHoveredDisabledOption(null);
                  }
                }}
                className="relative"
              >
                <button
                  type="button"
                  aria-disabled={isPrivateLockedByBranded}
                  onFocus={() => {
                    if (isPrivateLockedByBranded) {
                      setHoveredDisabledOption(option);
                    }
                  }}
                  onBlur={() => {
                    if (hoveredDisabledOption === option) {
                      setHoveredDisabledOption(null);
                    }
                  }}
                  onClick={() => {
                    if (isPrivateLockedByBranded) {
                      setHoveredDisabledOption(option);
                      return;
                    }
                    onChange(option);
                    setOpen(false);
                    setHoveredDisabledOption(null);
                  }}
                  title={
                    isPrivateLockedByBranded
                      ? TIKTOK_BRANDED_PRIVATE_TOOLTIP
                      : undefined
                  }
                  className={`flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                    isPrivateLockedByBranded
                      ? "cursor-not-allowed bg-zinc-900/50 text-zinc-500"
                      : isSelected
                        ? "bg-emerald-500/15 font-medium text-emerald-200"
                        : "text-zinc-200 hover:bg-zinc-800/90"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {isPrivateLockedByBranded && (
                      <Lock
                        size={13}
                        className="shrink-0 text-zinc-500"
                        aria-hidden="true"
                      />
                    )}
                    <span>{TIKTOK_PRIVACY_LABELS[option]}</span>
                  </span>

                  {isSelected && !isPrivateLockedByBranded && (
                    <Check
                      size={14}
                      weight="bold"
                      className="shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                  )}
                </button>

                {showTooltip && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute -top-11 left-2 right-2 z-40 rounded-lg border border-amber-500/40 bg-[#09090B] px-3 py-2 text-[11px] font-medium text-amber-200 shadow-xl"
                  >
                    {TIKTOK_BRANDED_PRIVATE_TOOLTIP}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
