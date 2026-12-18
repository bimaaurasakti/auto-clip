import type { Metadata } from "next";
import { PublicLegalShell } from "@/components/PublicLegalShell";

export const metadata: Metadata = {
  title: "Privacy Policy — AutoClip Studio",
  description:
    "Official Privacy Policy for AutoClip Studio detailing OAuth2 token handling, TikTok API data usage, storage, and user privacy rights.",
};

const CONTACT_EMAIL =
  process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "support@autoclip.example";

const EFFECTIVE_DATE = "December 18, 2026";

export default function PrivacyPolicyPage() {
  return (
    <PublicLegalShell activePath="/privacy">
      <article className="animate-panel-enter rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-10">
        <header className="border-b border-zinc-800 pb-6">
          <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">
            Privacy &amp; Data Protection
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-zinc-50 sm:text-4xl">
            Privacy Policy
          </h1>
          <p className="mt-2 text-sm text-zinc-400">
            Effective Date: {EFFECTIVE_DATE} &middot; Application: AutoClip Studio
          </p>
        </header>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              1. Overview
            </h2>
            <p>
              AutoClip Studio (&ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;the
              Service&rdquo;) respects your privacy and is committed to protecting the
              data processed when you connect your creator accounts and publish short-form
              video clips. This Privacy Policy explains what information we collect, how
              we use it, and how you control it.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              2. Information We Collect
            </h2>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                <strong className="text-zinc-100">OAuth 2.0 Credentials:</strong> When
                you authorize AutoClip Studio with TikTok, we process the authorization
                code, access token, refresh token, and granted scopes solely to perform
                the publishing and analytics actions you configure.
              </li>
              <li>
                <strong className="text-zinc-100">Basic Account Metadata:</strong>{" "}
                Platform identifiers (such as TikTok{" "}
                <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                  open_id
                </code>
                ) returned during OAuth2 token exchange.
              </li>
              <li>
                <strong className="text-zinc-100">Media &amp; Clip Metadata:</strong>{" "}
                Source video URLs, rendered 9:16 video files, captions, publish status,
                and post identifiers.
              </li>
              <li>
                <strong className="text-zinc-100">Performance Analytics:</strong>{" "}
                Public engagement metrics (views, likes, comments) retrieved for clips
                published via AutoClip Studio when analytics sync is enabled.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              3. How We Use Information
            </h2>
            <p>We use the collected data exclusively to:</p>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                Upload and publish user-approved vertical video clips to your TikTok
                account (via TikTok Content Posting API in Inbox/Draft or Direct Post
                mode).
              </li>
              <li>
                Refresh expired OAuth access tokens automatically using your stored
                refresh token so scheduled publishing continues without interruption.
              </li>
              <li>
                Display publishing status and video performance metrics inside your
                private AutoClip Studio dashboard.
              </li>
            </ul>
            <p>
              We do <strong className="text-zinc-100">not</strong> sell, rent, or trade
              your personal data, TikTok tokens, or video content to third parties.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              4. Data Storage, Security &amp; Retention
            </h2>
            <p>
              OAuth credentials (<code className="text-xs text-emerald-300">TIKTOK_CLIENT_KEY</code>,{" "}
              <code className="text-xs text-emerald-300">TIKTOK_CLIENT_SECRET</code>,{" "}
              <code className="text-xs text-emerald-300">TIKTOK_REFRESH_TOKEN</code>) are
              stored as encrypted environment secrets in your deployment and automation
              runner. Temporary rendered video files stored in object storage (Cloudflare
              R2) are used solely for review and publishing delivery.
            </p>
            <p>
              Admin dashboard routes are protected by authenticated HTTP-only session
              cookies signed with HMAC-SHA256.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              5. Your Rights &amp; Revoking Access
            </h2>
            <p>
              You may revoke AutoClip Studio&rsquo;s access to your TikTok data at any
              time from your TikTok app permissions settings. Upon revocation or
              deletion of your stored tokens, AutoClip Studio immediately ceases all API
              requests to your TikTok account.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              6. Contact Information
            </h2>
            <p>
              If you have questions about this Privacy Policy or wish to request data
              deletion, please contact{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-emerald-400 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-300"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </section>
        </div>
      </article>
    </PublicLegalShell>
  );
}
