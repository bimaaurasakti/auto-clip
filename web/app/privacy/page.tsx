import type { Metadata } from "next";
import { PublicLegalShell } from "@/components/PublicLegalShell";

export const metadata: Metadata = {
  title: "Privacy Policy — AutoClip Studio",
  description:
    "Official Privacy Policy for AutoClip Studio detailing OAuth2 token handling, TikTok API data usage, storage, and user privacy rights.",
};

const CONTACT_EMAIL =
  process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "timothypedia2001@gmail.com";

const EFFECTIVE_DATE = "December 18, 2026";

export default function PrivacyPolicyPage() {
  return (
    <PublicLegalShell activePath="/privacy">
      <article className="animate-panel-enter rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-10">
        <header className="flex items-start gap-4 border-b border-zinc-800 pb-6">
          <img
            src="/app-icon.jpg"
            alt="AutoClip Studio"
            width={56}
            height={56}
            className="h-14 w-14 shrink-0 rounded-xl border border-zinc-800 object-cover"
          />
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">
              Privacy &amp; Data Protection
            </p>
            <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-zinc-50 sm:text-4xl">
              Privacy Policy
            </h1>
            <p className="mt-2 text-sm text-zinc-400">
              Effective Date: {EFFECTIVE_DATE} &middot; Application: AutoClip Studio (Autoclip)
            </p>
          </div>
        </header>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              1. Overview and Definitions
            </h2>
            <p>
              In this Privacy Policy,{" "}
              <strong className="text-zinc-100">
                &ldquo;we&rdquo;, &ldquo;us&rdquo;, and &ldquo;our&rdquo;
              </strong>{" "}
              refer to the operator and independent developer of{" "}
              <strong className="text-zinc-100">AutoClip Studio</strong> (also listed on
              TikTok for Developers as{" "}
              <strong className="text-zinc-100">Autoclip</strong>, the
              &ldquo;Service&rdquo;), reachable at{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-emerald-400 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-300"
              >
                {CONTACT_EMAIL}
              </a>
              . We respect your privacy and are committed to protecting the data
              processed when you connect your creator accounts and publish short-form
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
                <strong className="text-zinc-100">Authorization Data:</strong> When you
                connect your TikTok account, we process the authorization tokens and
                approved permissions necessary to perform the publishing and analytics
                actions you request.
              </li>
              <li>
                <strong className="text-zinc-100">Basic Account Metadata:</strong> Basic
                platform identifiers provided during account authorization.
              </li>
              <li>
                <strong className="text-zinc-100">Media &amp; Clip Metadata:</strong>{" "}
                Source video references, processed short-form video files, captions, and
                publishing status information.
              </li>
              <li>
                <strong className="text-zinc-100">Performance Analytics:</strong>{" "}
                Engagement metrics (such as views, likes, and comments) for content
                published through the Service when analytics synchronization is enabled.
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
                Upload and publish user-approved short-form video content to your
                connected TikTok account.
              </li>
              <li>
                Maintain your authorized session so scheduled publishing can proceed
                without requiring repeated sign-ins.
              </li>
              <li>
                Provide publishing status updates and video performance summaries.
              </li>
            </ul>
            <p>
              We do <strong className="text-zinc-100">not</strong> sell, rent, or trade
              your personal data, authorization tokens, or video content to third
              parties.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              4. Data Storage, Security &amp; Retention
            </h2>
            <p>
              Authorization credentials are stored securely using access-controlled and
              encrypted storage practices. Temporary media files processed by the Service
              are retained only as long as needed to support review and publishing.
            </p>
            <p>
              We implement appropriate administrative and technical safeguards to protect
              your account data from unauthorized access, disclosure, or misuse.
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
