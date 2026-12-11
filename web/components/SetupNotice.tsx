"use client";

import { Database, Warning } from "@phosphor-icons/react";

interface SetupNoticeProps {
  hasSupabase: boolean;
  hasGithub?: boolean;
}

export function SetupNotice({
  hasSupabase,
  hasGithub = true,
}: SetupNoticeProps) {
  if (hasSupabase && hasGithub) {
    return null;
  }

  const missingVars: string[] = [];
  if (!hasSupabase) {
    missingVars.push("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
  }
  if (!hasGithub) {
    missingVars.push("GITHUB_PAT", "GITHUB_OWNER", "GITHUB_REPO");
  }

  return (
    <section
      aria-label="Panduan konfigurasi environment"
      className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-sm text-amber-100"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 text-amber-400">
          <Warning size={20} weight="bold" aria-hidden="true" />
        </span>
        <div className="space-y-2">
          <h2 className="font-semibold text-amber-200">
            Konfigurasi Environment Belum Lengkap
          </h2>
          <p className="text-zinc-300">
            Lengkapi variabel environment berikut pada Vercel atau{" "}
            <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-amber-200">
              web/.env.local
            </code>{" "}
            agar dashboard dapat terhubung penuh:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {missingVars.map((envName) => (
              <code
                key={envName}
                className="rounded border border-amber-500/30 bg-[#121215] px-2 py-0.5 font-mono text-xs text-amber-300"
              >
                {envName}
              </code>
            ))}
          </div>
          {!hasSupabase && (
            <p className="flex items-center gap-1.5 text-xs text-zinc-300">
              <Database size={14} aria-hidden="true" />
              <span>
                Pastikan skema database sudah dijalankan menggunakan{" "}
                <code className="font-mono text-zinc-200">
                  supabase/migrations/0001_initial_schema.sql
                </code>
                .
              </span>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
