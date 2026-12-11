import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Navbar } from "@/components/Navbar";
import "./globals.css";

export const metadata: Metadata = {
  title: "AutoClip Studio — Konsol Klip Vertikal Otomatis",
  description:
    "Konsol produksi dan kurasi klip video vertikal 9:16 untuk YouTube Shorts, TikTok, dan Instagram Reels.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="id" className="dark" data-type="software">
      <head>
        <meta name="page-type" content="software" />
        <meta name="site-kind" content="software" />
      </head>
      <body className="min-h-screen bg-[#09090B] text-[#FAFAFA] antialiased selection:bg-emerald-500/30 selection:text-emerald-100">
        <Navbar />
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </body>
    </html>
  );
}
