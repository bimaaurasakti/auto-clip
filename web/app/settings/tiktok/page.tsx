import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle,
  LinkSimple,
  ShieldCheck,
  WarningCircle,
} from "@phosphor-icons/react/dist/ssr";
import { getWebEnv } from "@/lib/env";
import { TikTokConnectedAccountCard } from "@/components/TikTokConnectedAccountCard";

export const metadata: Metadata = {
  title: "TikTok Integration — AutoClip Studio",
  description:
    "Connect your TikTok creator account via OAuth 2.0 to enable video publishing and analytics.",
};

export const dynamic = "force-dynamic";

export default function TikTokSettingsPage() {
  const env = getWebEnv();
  const redirectUri =
    env.tiktokRedirectUri ?? "https://auto-clip-lake.vercel.app/tiktok/callback";
  const scopes = env.tiktokScopes.split(",").map((s) => s.trim()).filter(Boolean);

  return (
    <div className="mx-auto max-w-3xl space-y-6 animate-panel-enter">
      <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-800 pb-6">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">
              Platform Integration
            </p>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
              Connect TikTok Account
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-zinc-400">
              Authorize AutoClip Studio using TikTok OAuth 2.0 (PKCE) directly
              from your browser to obtain your{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-emerald-300">
                TIKTOK_REFRESH_TOKEN
              </code>
              .
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
              env.hasTiktokOauthApp
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
          >
            {env.hasTiktokOauthApp ? (
              <>
                <CheckCircle size={14} weight="fill" aria-hidden="true" />
                <span>OAuth Ready</span>
              </>
            ) : (
              <>
                <WarningCircle size={14} weight="fill" aria-hidden="true" />
                <span>Env Required</span>
              </>
            )}
          </span>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-4">
            <p className="text-xs font-medium text-zinc-500">App Credentials</p>
            <p className="mt-1 text-sm font-medium text-zinc-100">
              {env.hasTiktokOauthApp
                ? "TIKTOK_CLIENT_KEY & SECRET configured"
                : "Missing TIKTOK_CLIENT_KEY / SECRET"}
            </p>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-4">
            <p className="text-xs font-medium text-zinc-500">Redirect URI</p>
            <p className="mt-1 truncate font-mono text-xs text-zinc-200">
              {redirectUri}
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-zinc-800 bg-[#09090B] p-4">
          <p className="text-xs font-medium text-zinc-500">Requested Scopes</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {scopes.map((scope) => (
              <span
                key={scope}
                className="rounded-md border border-zinc-700/80 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-emerald-300"
              >
                {scope}
              </span>
            ))}
          </div>
        </div>

        {!env.hasTiktokOauthApp && (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-200"
          >
            <p className="font-semibold text-amber-100">
              Setup Required in Vercel Environment Variables
            </p>
            <p className="mt-1">
              Tambahkan <code className="font-mono">TIKTOK_CLIENT_KEY</code> dan{" "}
              <code className="font-mono">TIKTOK_CLIENT_SECRET</code> dari TikTok
              Developer Portal (Sandbox atau Production) ke Environment Variables
              Vercel, lalu redeploy.
            </p>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {env.hasTiktokOauthApp ? (
            <a
              href="/api/tiktok/oauth/start"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <LinkSimple size={18} weight="bold" aria-hidden="true" />
              <span>Connect TikTok Account</span>
              <ArrowRight size={16} weight="bold" aria-hidden="true" />
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="inline-flex min-h-11 cursor-not-allowed items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-800 px-5 py-2.5 text-sm font-semibold text-zinc-500"
            >
              <LinkSimple size={18} weight="bold" aria-hidden="true" />
              <span>Connect TikTok Account</span>
            </button>
          )}

          <Link
            href="/review"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <span>Open Clip Review</span>
          </Link>
        </div>
      </section>

      <TikTokConnectedAccountCard />

      <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
          <ShieldCheck size={18} className="text-emerald-400" aria-hidden="true" />
          <span>How Authorization Works</span>
        </div>
        <ol className="mt-4 space-y-2.5 text-sm text-zinc-400">
          <li>
            1. Click <strong className="text-zinc-200">Connect TikTok Account</strong> to open TikTok&rsquo;s official OAuth 2.0 consent screen with PKCE security.
          </li>
          <li>
            2. Approve the requested permissions for your TikTok creator account.
          </li>
          <li>
            3. You will be redirected back to this app where your{" "}
            <code className="font-mono text-xs text-emerald-300">TIKTOK_REFRESH_TOKEN</code>{" "}
            is exchanged securely on the server and ready to copy.
          </li>
        </ol>
      </section>
    </div>
  );
}
