import Link from "next/link";
import {
  ArrowRight,
  CheckCircle,
  EnvelopeSimple,
  FilmStrip,
  Scissors,
  ShieldCheck,
  Sparkle,
  UploadSimple,
} from "@phosphor-icons/react/dist/ssr";

const CONTACT_EMAIL =
  process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() || "timothypedia2001@gmail.com";

const FEATURES = [
  {
    icon: Scissors,
    title: "Smart Clip Creation",
    description:
      "Turn long-form videos into vertical 9:16 short clips with clean framing and readable captions ready for mobile viewing.",
  },
  {
    icon: CheckCircle,
    title: "Creator Review First",
    description:
      "Preview every clip, refine titles and descriptions, and explicitly approve each post before anything is uploaded.",
  },
  {
    icon: UploadSimple,
    title: "TikTok Publishing",
    description:
      "Connect your TikTok creator account via OAuth 2.0 to send approved clips as drafts or publish directly with your chosen privacy settings.",
  },
] as const;

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Connect your creator account",
    detail:
      "Authorize AutoClip Studio using TikTok's official OAuth 2.0 consent screen. Revoke access anytime in TikTok settings.",
  },
  {
    step: "02",
    title: "Review and approve clips",
    detail:
      "Check vertical framing, captions, and post copy in your studio workspace before publishing.",
  },
  {
    step: "03",
    title: "Publish on your terms",
    detail:
      "Deliver approved clips to your TikTok Inbox as drafts or publish directly when ready.",
  },
] as const;

const FAQS = [
  {
    question: "Does AutoClip Studio post videos without my permission?",
    answer:
      "No. Every clip must be reviewed and explicitly approved before it is uploaded to your TikTok account.",
  },
  {
    question: "How do I disconnect my TikTok account?",
    answer:
      "You can revoke AutoClip Studio's access at any time directly from your TikTok app security and permissions settings.",
  },
  {
    question: "What permissions does AutoClip Studio request?",
    answer:
      "Only the minimum permissions needed to identify your account during OAuth sign-in and upload or publish approved video clips.",
  },
] as const;

export function PublicLandingPage() {
  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA]">
      <header className="border-b border-zinc-800/80 bg-[#09090B]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 rounded-lg px-1 py-1 text-zinc-50 transition-colors hover:text-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <img
              src="/app-icon.jpg"
              alt="AutoClip Studio"
              width={32}
              height={32}
              className="h-8 w-8 rounded-lg border border-zinc-800 object-cover"
            />
            <span className="text-base font-semibold tracking-tight">
              AutoClip Studio
            </span>
          </Link>

          <nav
            aria-label="Public navigation"
            className="flex flex-wrap items-center gap-2"
          >
            <a
              href="#features"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Features
            </a>
            <a
              href="#faq"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              FAQ
            </a>
            <Link
              href="/terms"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Terms
            </Link>
            <Link
              href="/privacy"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Privacy
            </Link>
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1.5 text-sm font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <span>Sign in</span>
              <ArrowRight size={14} weight="bold" aria-hidden="true" />
            </Link>
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-4 py-14 sm:px-6 sm:py-20">
        <section className="animate-panel-enter">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <Sparkle size={14} weight="fill" aria-hidden="true" />
            <span>Short-Form Video Workflow for Creators</span>
          </div>

          <h1 className="mt-5 max-w-3xl text-4xl font-bold tracking-tight text-zinc-50 sm:text-5xl">
            Turn long-form videos into approved vertical clips for TikTok.
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
            AutoClip Studio (Autoclip) helps creators transform their own videos
            into 9:16 clips, review every caption before posting, and publish
            approved content to TikTok via official OAuth 2.0 authorization.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <FilmStrip size={18} weight="bold" aria-hidden="true" />
              <span>Open Studio</span>
              <ArrowRight size={16} weight="bold" aria-hidden="true" />
            </Link>
            <Link
              href="/privacy"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-5 py-2.5 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <ShieldCheck size={18} aria-hidden="true" />
              <span>Privacy &amp; Data Safety</span>
            </Link>
          </div>
        </section>

        <section id="features" className="mt-16 grid gap-4 sm:grid-cols-3">
          {FEATURES.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="rounded-2xl border border-zinc-800 bg-[#121215] p-6"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                  <Icon size={20} weight="bold" aria-hidden="true" />
                </span>
                <h2 className="mt-4 text-base font-semibold text-zinc-100">
                  {item.title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                  {item.description}
                </p>
              </div>
            );
          })}
        </section>

        <section className="mt-14 rounded-2xl border border-zinc-800 bg-[#121215] p-6 sm:p-8">
          <h2 className="text-lg font-semibold text-zinc-50">
            How AutoClip Studio Works with TikTok
          </h2>
          <div className="mt-6 grid gap-6 sm:grid-cols-3">
            {WORKFLOW_STEPS.map((item) => (
              <div key={item.step} className="space-y-2">
                <span className="font-mono text-xs font-semibold text-emerald-400">
                  STEP {item.step}
                </span>
                <h3 className="text-sm font-semibold text-zinc-100">
                  {item.title}
                </h3>
                <p className="text-sm leading-relaxed text-zinc-400">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section id="faq" className="mt-14 space-y-4">
          <h2 className="text-lg font-semibold text-zinc-50">
            Frequently Asked Questions
          </h2>
          <div className="grid gap-4 sm:grid-cols-3">
            {FAQS.map((item) => (
              <div
                key={item.question}
                className="rounded-2xl border border-zinc-800 bg-[#121215] p-5"
              >
                <h3 className="text-sm font-semibold text-zinc-100">
                  {item.question}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                  {item.answer}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-14 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-800 bg-[#121215] p-6">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-zinc-100">
              Need help or have privacy questions?
            </h2>
            <p className="text-sm text-zinc-400">
              Contact the AutoClip Studio (Autoclip) team directly for support
              or data deletion requests.
            </p>
          </div>
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <EnvelopeSimple size={16} aria-hidden="true" />
            <span>{CONTACT_EMAIL}</span>
          </a>
        </section>
      </div>

      <footer className="border-t border-zinc-800/80 py-6">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-zinc-500 sm:px-6">
          <div className="flex items-center gap-2">
            <img
              src="/app-icon.jpg"
              alt="AutoClip Studio"
              width={20}
              height={20}
              className="h-5 w-5 rounded object-cover"
            />
            <p>
              &copy; {new Date().getFullYear()} AutoClip Studio (Autoclip). All
              rights reserved.
            </p>
          </div>
          <div className="flex items-center gap-4">
            <Link
              href="/terms"
              className="transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Terms of Service
            </Link>
            <Link
              href="/privacy"
              className="transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Privacy Policy
            </Link>
            <Link
              href="/login"
              className="transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Sign in
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
