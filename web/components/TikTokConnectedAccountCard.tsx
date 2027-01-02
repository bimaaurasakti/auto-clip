"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowsClockwise,
  CheckCircle,
  SpinnerGap,
  WarningCircle,
} from "@phosphor-icons/react";
import { TIKTOK_PRIVACY_LABELS } from "@/lib/tiktok";
import type { TikTokCreatorInfo } from "@/lib/types";

function formatDurationLimit(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "-";
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function TikTokConnectedAccountCard() {
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [creatorInfo, setCreatorInfo] = useState<TikTokCreatorInfo | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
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
        setConnected(false);
        setCreatorInfo(null);
        setError(data.error ?? "Failed to query TikTok creator account.");
        return;
      }
      if (data.connected && data.creatorInfo) {
        setConnected(true);
        setCreatorInfo(data.creatorInfo);
      } else {
        setConnected(false);
        setCreatorInfo(null);
        setError(null);
      }
    } catch {
      setConnected(false);
      setCreatorInfo(null);
      setError("Network error while checking connected TikTok account.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  return (
    <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Connected Creator Profile
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Live status queried from TikTok{" "}
            <code className="font-mono text-zinc-300">
              /v2/post/publish/creator_info/query/
            </code>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          <ArrowsClockwise
            size={14}
            className={loading ? "animate-spin" : ""}
            aria-hidden="true"
          />
          <span>Refresh Creator Info</span>
        </button>
      </div>

      {loading ? (
        <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-[#09090B] p-4 text-xs text-zinc-400">
          <SpinnerGap
            size={16}
            className="animate-spin text-emerald-400"
            aria-hidden="true"
          />
          <span>Checking connected TikTok creator account...</span>
        </div>
      ) : connected && creatorInfo ? (
        <div className="mt-4 space-y-4 rounded-xl border border-emerald-500/25 bg-[#09090B] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {creatorInfo.creator_avatar_url ? (
                <img
                  src={creatorInfo.creator_avatar_url}
                  alt={creatorInfo.creator_nickname}
                  width={44}
                  height={44}
                  className="h-11 w-11 rounded-full border border-zinc-700 object-cover"
                />
              ) : (
                <div className="flex h-11 w-11 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-sm font-semibold text-emerald-300">
                  {creatorInfo.creator_nickname.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div>
                <p className="text-sm font-semibold text-zinc-50">
                  {creatorInfo.creator_nickname}
                </p>
                {creatorInfo.creator_username && (
                  <p className="font-mono text-xs text-zinc-400">
                    @{creatorInfo.creator_username}
                  </p>
                )}
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle size={14} weight="fill" aria-hidden="true" />
              <span>Connected</span>
            </span>
          </div>

          <div className="grid gap-3 border-t border-zinc-800 pt-3 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Available Privacy Options
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {creatorInfo.privacy_level_options.map((opt) => (
                  <span
                    key={opt}
                    className="rounded-md border border-zinc-800 bg-[#121215] px-2 py-0.5 text-[11px] text-zinc-200"
                  >
                    {TIKTOK_PRIVACY_LABELS[opt]}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Max Video Duration
              </p>
              <p className="mt-1.5 font-mono text-xs text-zinc-200">
                {formatDurationLimit(creatorInfo.max_video_post_duration_sec)} (
                {creatorInfo.max_video_post_duration_sec}s)
              </p>
            </div>
          </div>

          {!creatorInfo.can_post && creatorInfo.cannot_post_reason && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
            >
              <WarningCircle
                size={15}
                weight="bold"
                className="mt-0.5 shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <span>{creatorInfo.cannot_post_reason}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-zinc-800 bg-[#09090B] p-4 text-xs text-zinc-400">
          {error ? (
            <p className="text-rose-300">{error}</p>
          ) : (
            <p>
              No TikTok creator account is connected yet. Click{" "}
              <strong className="text-zinc-200">Connect TikTok Account</strong>{" "}
              above to authorize via OAuth 2.0.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
