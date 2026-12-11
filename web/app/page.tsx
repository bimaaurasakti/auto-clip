import { QueueDashboardClient } from "@/components/QueueDashboardClient";
import { getWebEnv } from "@/lib/env";
import {
  createSupabaseWebRepository,
  summarizeQueue,
} from "@/lib/supabase";
import type { QueueSummary, VideoQueueItem } from "@/lib/types";

export const dynamic = "force-dynamic";

const EMPTY_SUMMARY: QueueSummary = {
  queuedCount: 0,
  processingCount: 0,
  completedCount: 0,
  failedCount: 0,
};

export default async function DashboardPage() {
  const env = getWebEnv();

  let items: VideoQueueItem[] = [];
  let summary: QueueSummary = EMPTY_SUMMARY;
  let initialError: string | null = null;

  if (env.hasSupabase) {
    try {
      const repo = createSupabaseWebRepository(env);
      items = await repo.listQueue();
      summary = summarizeQueue(items);
    } catch (err) {
      initialError =
        err instanceof Error
          ? err.message
          : "Gagal terhubung ke Supabase untuk memuat antrean.";
    }
  }

  return (
    <QueueDashboardClient
      initialItems={items}
      initialSummary={summary}
      hasSupabase={env.hasSupabase}
      hasGithub={env.hasGithub}
      initialError={initialError}
    />
  );
}
