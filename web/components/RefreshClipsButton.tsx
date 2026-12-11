"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowsClockwise } from "@phosphor-icons/react";

export function RefreshClipsButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleRefresh() {
    startTransition(() => {
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      onClick={handleRefresh}
      disabled={isPending}
      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-800 bg-[#121215] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-[background-color,border-color,transform] duration-[140ms] [transition-timing-function:var(--ease-standard)] hover:border-zinc-700 hover:bg-zinc-900 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
    >
      <ArrowsClockwise
        size={15}
        weight="bold"
        aria-hidden="true"
        className={isPending ? "animate-spin text-emerald-400" : "text-zinc-400"}
      />
      <span>{isPending ? "Menyegarkan..." : "Segarkan Status"}</span>
    </button>
  );
}
