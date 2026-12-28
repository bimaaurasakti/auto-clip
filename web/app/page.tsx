import { cookies } from "next/headers";
import { Navbar } from "@/components/Navbar";
import { PublicLandingPage } from "@/components/PublicLandingPage";
import { QueueDashboardClient } from "@/components/QueueDashboardClient";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { getWebEnv } from "@/lib/env";
import {
  createSupabaseWebRepository,
  summarizeQueue,
} from "@/lib/supabase";
import type {
  QueuePauseState,
  QueueSummary,
  VideoQueueItem,
} from "@/lib/types";

export const dynamic = "force-dynamic";

const EMPTY_SUMMARY: QueueSummary = {
  queuedCount: 0,
  processingCount: 0,
  completedCount: 0,
  failedCount: 0,
};

export default async function DashboardPage() {
  const env = getWebEnv();
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated =
    Boolean(env.hasAuth && env.sessionSecret) &&
    (await verifySessionToken(sessionToken, env.sessionSecret!));

  if (!isAuthenticated) {
    return <PublicLandingPage />;
  }

  let items: VideoQueueItem[] = [];
  let summary: QueueSummary = EMPTY_SUMMARY;
  let initialPauseState: QueuePauseState = { isPaused: false, updatedAt: null };
  let initialError: string | null = null;

  if (env.hasSupabase) {
    try {
      const repo = createSupabaseWebRepository(env);
      items = await repo.listQueue();
      summary = summarizeQueue(items);
      try {
        initialPauseState = await repo.getQueuePauseState();
      } catch {
        // Fallback to active if app_settings migration has not been applied yet
        initialPauseState = { isPaused: false, updatedAt: null };
      }
    } catch (err) {
      initialError =
        err instanceof Error
          ? err.message
          : "Gagal terhubung ke Supabase untuk memuat antrean.";
    }
  }

  return (
    <>
      <div className="-mx-4 -mt-6 mb-6 sm:-mx-6 lg:-mx-8">
        <Navbar forceShow />
      </div>
      <QueueDashboardClient
        initialItems={items}
        initialSummary={summary}
        initialPauseState={initialPauseState}
        hasSupabase={env.hasSupabase}
        hasGithub={env.hasGithub}
        initialError={initialError}
      />
    </>
  );
}
