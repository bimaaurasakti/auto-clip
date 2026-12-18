import Link from "next/link";
import type { ReactNode } from "react";
import { Scissors } from "@phosphor-icons/react/dist/ssr";

interface PublicLegalShellProps {
  activePath: "/terms" | "/privacy" | "/tiktok/callback";
  children: ReactNode;
}

const PUBLIC_LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/tiktok/callback", label: "OAuth Callback" },
] as const;

export function PublicLegalShell({
  activePath,
  children,
}: PublicLegalShellProps) {
  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA]">
      <header className="border-b border-zinc-800/80 bg-[#09090B]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link
            href="/terms"
            className="inline-flex items-center gap-2.5 rounded-lg px-1 py-1 text-zinc-50 transition-colors hover:text-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
              <Scissors size={18} weight="bold" aria-hidden="true" />
            </span>
            <span className="text-base font-semibold tracking-tight">
              AutoClip Studio
            </span>
          </Link>

          <nav
            aria-label="Legal and integration navigation"
            className="flex flex-wrap items-center gap-1"
          >
            {PUBLIC_LINKS.map((item) => {
              const isActive = activePath === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    isActive
                      ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                      : "border border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-12">
        {children}
      </div>

      <footer className="border-t border-zinc-800/80 py-6">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-zinc-500 sm:px-6">
          <p>&copy; {new Date().getFullYear()} AutoClip Studio. All rights reserved.</p>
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
              Studio Login
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
