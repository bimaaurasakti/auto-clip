import type { Metadata } from "next";
import { PublicLegalShell } from "@/components/PublicLegalShell";

export const metadata: Metadata = {
  title: "Terms of Service — AutoClip Studio",
  description:
    "Official Terms of Service for AutoClip Studio, an automated vertical video clipping and multi-platform publishing platform.",
};

const CONTACT_EMAIL =
  process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "support@autoclip.example";

const EFFECTIVE_DATE = "December 18, 2026";

export default function TermsOfServicePage() {
  return (
    <PublicLegalShell activePath="/terms">
      <article className="animate-panel-enter rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-10">
        <header className="border-b border-zinc-800 pb-6">
          <p className="text-xs font-medium uppercase tracking-wider text-emerald-400">
            Legal Documentation
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-zinc-50 sm:text-4xl">
            Terms of Service
          </h1>
          <p className="mt-2 text-sm text-zinc-400">
            Effective Date: {EFFECTIVE_DATE} &middot; Application: AutoClip Studio
          </p>
        </header>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              1. Acceptance of Terms
            </h2>
            <p>
              By accessing or using AutoClip Studio (&ldquo;Service&rdquo;), you agree to
              be bound by these Terms of Service (&ldquo;Terms&rdquo;). If you are using
              the Service on behalf of an organization or creator channel, you represent
              that you have authority to bind that entity to these Terms.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              2. Description of Service
            </h2>
            <p>
              AutoClip Studio is a creator workflow and media automation tool that
              transforms long-form video content into vertical 9:16 short-form clips with
              subtitles, framing, and metadata curation, and publishes user-approved
              clips to connected social media platforms including TikTok, YouTube
              Shorts, and Instagram Reels.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              3. Third-Party Platform Integrations (TikTok API)
            </h2>
            <p>
              When you connect your TikTok account to AutoClip Studio via OAuth 2.0, you
              authorize the Service to act on your behalf strictly within the scopes you
              approve (such as{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                user.info.basic
              </code>
              ,{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                video.upload
              </code>
              ,{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                video.publish
              </code>
              , and{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                video.list
              </code>
              ). Your use of TikTok through AutoClip Studio remains subject to
              TikTok&rsquo;s Terms of Service and Community Guidelines.
            </p>
            <p>
              You may revoke AutoClip Studio&rsquo;s access to your TikTok account at
              any time through your TikTok account security settings or by removing your
              stored credentials from your AutoClip Studio environment.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              4. Content Ownership and User Responsibilities
            </h2>
            <p>
              You retain all ownership rights to the source videos, generated clips,
              captions, and metadata processed through AutoClip Studio. You are solely
              responsible for ensuring that:
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                You own or have valid licenses and permissions for all video, audio, and
                visual assets submitted to the Service.
              </li>
              <li>
                All published clips comply with applicable copyright laws, privacy laws,
                and the policies of destination platforms such as TikTok.
              </li>
              <li>
                You review and approve clips before publishing when operating in curated
                or draft/inbox mode.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              5. Prohibited Conduct
            </h2>
            <p>
              You agree not to use AutoClip Studio to distribute spam, deceptive or
              automated mass-harassment content, infringing media, malware, or any
              material that violates TikTok&rsquo;s Developer Terms or Community
              Guidelines.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              6. Availability and Disclaimer of Warranties
            </h2>
            <p>
              The Service is provided on an &ldquo;as is&rdquo; and &ldquo;as
              available&rdquo; basis. While we strive for reliable video processing and
              publishing, we do not guarantee uninterrupted access to third-party APIs or
              specific algorithmic performance on destination platforms.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              7. Limitation of Liability
            </h2>
            <p>
              To the maximum extent permitted by law, AutoClip Studio and its operators
              shall not be liable for any indirect, incidental, special, or consequential
              damages resulting from your use of the Service or third-party platform API
              changes, rate limits, or account actions.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              8. Changes and Contact
            </h2>
            <p>
              We may update these Terms from time to time by posting the revised version
              on this page with an updated effective date. For questions regarding these
              Terms, contact us at{" "}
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
