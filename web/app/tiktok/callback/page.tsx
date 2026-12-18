"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle,
  Copy,
  Key,
  TerminalWindow,
  WarningCircle,
} from "@phosphor-icons/react";
import { PublicLegalShell } from "@/components/PublicLegalShell";

function CallbackContent() {
  const searchParams = useSearchParams();
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const scopes = searchParams.get("scopes");
  const error = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");

  const [copiedField, setCopiedField] = useState<"code" | "url" | null>(null);

  async function copyText(value: string, field: "code" | "url") {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard API may be blocked in non-secure contexts
    }
  }

  const fullUrl =
    typeof window !== "undefined" ? window.location.href : "";

  return (
    <section className="animate-panel-enter rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-10">
      <header className="border-b border-zinc-800 pb-6">
        <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">
          TikTok OAuth 2.0 Redirect Endpoint
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
          TikTok Authorization Callback
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          Use this HTTPS endpoint as your Redirect URI in the TikTok Developer
          Portal, then paste the captured authorization code into the local
          AutoClip CLI.
        </p>
      </header>

      <div className="mt-6 space-y-6">
        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200"
          >
            <div className="flex items-start gap-3">
              <WarningCircle
                size={20}
                weight="bold"
                className="mt-0.5 shrink-0 text-rose-400"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-semibold text-rose-100">
                  Authorization Failed: {error}
                </p>
                {errorDescription && (
                  <p className="text-xs text-rose-200/90">{errorDescription}</p>
                )}
              </div>
            </div>
          </div>
        ) : code ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">
              <div className="flex items-start gap-3">
                <CheckCircle
                  size={20}
                  weight="bold"
                  className="mt-0.5 shrink-0 text-emerald-400"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-semibold text-emerald-100">
                    Authorization Code Captured
                  </p>
                  <p className="mt-0.5 text-xs text-emerald-200/80">
                    Copy the code or full callback URL below and paste it into{" "}
                    <code className="rounded bg-zinc-900/80 px-1.5 py-0.5 font-mono text-emerald-300">
                      python -m worker.scripts.tiktok_auth
                    </code>
                    .
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-zinc-800 bg-[#09090B] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                  <Key size={14} className="text-emerald-400" aria-hidden="true" />
                  Authorization Code
                </span>
                <button
                  type="button"
                  onClick={() => copyText(code, "code")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <Copy size={14} aria-hidden="true" />
                  <span>{copiedField === "code" ? "Copied!" : "Copy Code"}</span>
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-zinc-800/80 bg-[#121215] p-3 font-mono text-xs text-zinc-100">
                {code}
              </pre>

              {state && (
                <div className="pt-1 text-xs text-zinc-400">
                  <span className="font-medium text-zinc-300">State:</span>{" "}
                  <code className="font-mono text-zinc-200">{state}</code>
                </div>
              )}

              {scopes && (
                <div className="text-xs text-zinc-400">
                  <span className="font-medium text-zinc-300">Scopes:</span>{" "}
                  <code className="font-mono text-zinc-200">{scopes}</code>
                </div>
              )}

              {fullUrl && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => copyText(fullUrl, "url")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    <Copy size={14} aria-hidden="true" />
                    <span>
                      {copiedField === "url"
                        ? "Full URL Copied!"
                        : "Copy Full Callback URL"}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-5 text-sm text-zinc-300">
            <div className="flex items-start gap-3">
              <TerminalWindow
                size={20}
                weight="bold"
                className="mt-0.5 shrink-0 text-emerald-400"
                aria-hidden="true"
              />
              <div className="space-y-2">
                <p className="font-semibold text-zinc-100">
                  Waiting for TikTok OAuth Redirect
                </p>
                <p className="text-xs leading-relaxed text-zinc-400">
                  No <code className="font-mono text-zinc-200">code</code> query
                  parameter was found in the URL. Start the authorization flow
                  from your terminal using:
                </p>
                <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-[#121215] p-3 font-mono text-xs text-emerald-300">
                  python -m worker.scripts.tiktok_auth
                </pre>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default function TikTokCallbackPage() {
  return (
    <PublicLegalShell activePath="/tiktok/callback">
      <Suspense
        fallback={
          <div className="rounded-2xl border border-zinc-800 bg-[#121215] p-8 text-center text-sm text-zinc-400">
            Reading callback parameters...
          </div>
        }
      >
        <CallbackContent />
      </Suspense>
    </PublicLegalShell>
  );
}
