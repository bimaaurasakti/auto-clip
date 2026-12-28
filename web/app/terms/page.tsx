import type { Metadata } from "next";
import { PublicLegalShell } from "@/components/PublicLegalShell";

export const metadata: Metadata = {
  title: "Terms of Service — AutoClip Studio",
  description:
    "Official Terms of Service for AutoClip Studio, an automated vertical video clipping and multi-platform publishing platform.",
};

const CONTACT_EMAIL =
  process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "timothypedia2001@gmail.com";

const EFFECTIVE_DATE = "December 18, 2026";

export default function TermsOfServicePage() {
  return (
    <PublicLegalShell activePath="/terms">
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
              Legal Documentation
            </p>
            <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-zinc-50 sm:text-4xl">
              Terms of Service
            </h1>
            <p className="mt-2 text-sm text-zinc-400">
              Effective Date: {EFFECTIVE_DATE} &middot; Application: AutoClip Studio (Autoclip)
            </p>
          </div>
        </header>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-zinc-100">
              1. Introduction, Definitions, and Acceptance of Terms
            </h2>
            <p>
              These Terms of Service (&ldquo;Terms&rdquo;) govern your access to and use
              of <strong className="text-zinc-100">AutoClip Studio</strong> (also listed
              on TikTok for Developers as{" "}
              <strong className="text-zinc-100">Autoclip</strong>), a web application
              available at{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-emerald-300">
                https://auto-clip-lake.vercel.app
              </code>{" "}
              (the &ldquo;Service&rdquo;).
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                <strong className="text-zinc-100">
                  &ldquo;We&rdquo;, &ldquo;us&rdquo;, and &ldquo;our&rdquo;
                </strong>{" "}
                refer to the operator and independent developer of{" "}
                <strong className="text-zinc-100">AutoClip Studio (Autoclip)</strong>,
                reachable at{" "}
                <a
                  href={`mailto:${CONTACT_EMAIL}`}
                  className="text-emerald-400 underline decoration-emerald-500/40 underline-offset-4 hover:text-emerald-300"
                >
                  {CONTACT_EMAIL}
                </a>
                .
              </li>
              <li>
                <strong className="text-zinc-100">
                  &ldquo;You&rdquo; and &ldquo;your&rdquo;
                </strong>{" "}
                refer to the individual creator, account holder, or organization
                accessing or using the Service.
              </li>
            </ul>
            <p>
              By accessing or using AutoClip Studio, you agree to be bound by these
              Terms. If you are using the Service on behalf of an organization or creator
              channel, you represent that you have authority to bind that entity to
              these Terms.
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
              authorize the Service to access your account strictly within the
              permissions you explicitly approve for profile identification, video
              uploading, publishing, and viewing video performance metrics. Your use of
              TikTok through AutoClip Studio remains subject to TikTok&rsquo;s Terms of
              Service and Community Guidelines.
            </p>
            <p>
              You may revoke AutoClip Studio&rsquo;s access to your TikTok account at
              any time through your TikTok account security settings.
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
                You review and approve content before it is published on your connected
                accounts.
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
