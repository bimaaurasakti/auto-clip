"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  FilmStrip,
  LinkSimple,
  ListNumbers,
  PlayCircle,
  SignOut,
  Subtitles,
} from "@phosphor-icons/react";

const NAV_ITEMS = [
  { href: "/", label: "Antrean", icon: ListNumbers },
  { href: "/review", label: "Review Klip", icon: PlayCircle },
  { href: "/gallery", label: "Galeri", icon: FilmStrip },
  { href: "/settings/subtitles", label: "Subtitle AI", icon: Subtitles },
  { href: "/settings/tiktok", label: "TikTok", icon: LinkSimple },
] as const;

const HIDDEN_NAVBAR_PREFIXES = [
  "/login",
  "/terms",
  "/privacy",
  "/tiktok/callback",
] as const;

export function Navbar({ forceShow = false }: { forceShow?: boolean } = {}) {
  const pathname = usePathname();
  const router = useRouter();
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  if (
    !forceShow &&
    (pathname === "/" ||
      HIDDEN_NAVBAR_PREFIXES.some((prefix) => pathname.startsWith(prefix)))
  ) {
    return null;
  }

  async function handleLogout() {
    if (isLoggingOut) {
      return;
    }
    setIsLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
      setIsLoggingOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800 bg-[#09090B]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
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
          aria-label="Navigasi utama"
          className="order-3 flex w-full items-center gap-1 overflow-x-auto border-t border-zinc-800/80 pt-2 sm:order-2 sm:w-auto sm:border-t-0 sm:pt-0"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  isActive
                    ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                    : "border border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                }`}
              >
                <Icon size={17} weight={isActive ? "fill" : "regular"} aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="order-2 sm:order-3">
          <button
            type="button"
            onClick={handleLogout}
            disabled={isLoggingOut}
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-zinc-800 bg-[#121215] px-3 py-1.5 text-sm font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <SignOut size={16} aria-hidden="true" />
            <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
