import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getWebEnv, type WebEnv } from "@/lib/env";
import type {
  ClipItem,
  ClipSourceInfo,
  ClipUpdatePatch,
  ClipValidationStatus,
  QueuePauseState,
  QueueStatus,
  QueueSummary,
  SubtitleCorrectionItem,
  SubtitleCorrectionScope,
  SubtitleEditLogItem,
  SubtitleLearningStats,
  TikTokPostSettings,
  VideoQueueItem,
} from "@/lib/types";

export interface TikTokStoredOAuthTokens {
  refreshToken: string;
  accessToken?: string | null;
  accessTokenExpiresAt?: string | null;
  openId?: string | null;
  scope?: string | null;
  refreshExpiresIn?: number | null;
  updatedAt?: string | null;
}

export type { QueuePauseState };

export type QueueReorderDirection = "up" | "down";

export interface EnqueueVideoInput {
  youtubeUrl: string;
  youtubeVideoId: string;
  title?: string | null;
  fetchTitle?: (canonicalUrl: string) => Promise<string | null>;
}

export class DuplicateVideoError extends Error {
  readonly existing: VideoQueueItem;

  constructor(
    existing: VideoQueueItem,
    message = "Video sudah ada di dalam antrean.",
  ) {
    super(message);
    this.name = "DuplicateVideoError";
    this.existing = existing;
  }
}

export class QueueConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueConflictError";
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ClipConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClipConflictError";
  }
}

export interface WebRepository {
  listQueue(): Promise<VideoQueueItem[]>;
  enqueueVideo(input: EnqueueVideoInput): Promise<VideoQueueItem>;
  reorderQueueItem(
    id: string,
    direction: QueueReorderDirection,
  ): Promise<VideoQueueItem[]>;
  deleteQueueItem(id: string): Promise<void>;
  getQueuePauseState(): Promise<QueuePauseState>;
  setQueuePaused(paused: boolean): Promise<QueuePauseState>;
  getTikTokOAuthTokens?(): Promise<TikTokStoredOAuthTokens | null>;
  saveTikTokOAuthTokens?(input: {
    refreshToken: string;
    accessToken?: string | null;
    accessTokenExpiresAt?: string | null;
    openId?: string | null;
    scope?: string | null;
    refreshExpiresIn?: number | null;
  }): Promise<void>;
  hasProcessedQueueSince(isoTimestamp: string): Promise<boolean>;
  listClips(
    status?: ClipValidationStatus | readonly ClipValidationStatus[],
  ): Promise<ClipItem[]>;
  getClip(id: string): Promise<ClipItem | null>;
  updateClip(id: string, patch: ClipUpdatePatch): Promise<ClipItem>;
  recordSubtitleEditLearning?(input: {
    clipId: string;
    channelId: string | null;
    beforeText: string;
    afterText: string;
    replacements: Array<{ wrong: string; right: string }>;
    autoApplyThreshold?: number;
  }): Promise<void>;
  listSubtitleCorrections?(filter?: {
    scope?: SubtitleCorrectionScope;
    channelId?: string | null;
  }): Promise<SubtitleCorrectionItem[]>;
  createSubtitleCorrection?(input: {
    scope: SubtitleCorrectionScope;
    channel_id: string | null;
    wrong_text: string;
    correct_text: string;
    auto_apply_rule?: boolean;
  }): Promise<SubtitleCorrectionItem>;
  updateSubtitleCorrection?(
    id: string,
    patch: Partial<Pick<SubtitleCorrectionItem, "correct_text" | "is_active" | "auto_apply_rule" | "scope" | "channel_id">>,
  ): Promise<SubtitleCorrectionItem>;
  deleteSubtitleCorrection?(id: string): Promise<void>;
  listSubtitleEditLogs?(limit?: number): Promise<SubtitleEditLogItem[]>;
  getSubtitleLearningStats?(): Promise<SubtitleLearningStats>;
}

export type QueueRepository = WebRepository;

const ACTIVE_QUEUE_STATUSES: ReadonlySet<QueueStatus> = new Set([
  "PROCESSING",
  "QUEUED",
  "RETRY_TOMORROW",
]);

const REORDERABLE_QUEUE_STATUSES: ReadonlySet<QueueStatus> = new Set([
  "QUEUED",
  "RETRY_TOMORROW",
]);

function compareTimestampsDesc(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return tb - ta;
  }
  return b.localeCompare(a);
}

function compareTimestampsAsc(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.localeCompare(b);
}

export function summarizeQueue(items: VideoQueueItem[]): QueueSummary {
  let queuedCount = 0;
  let processingCount = 0;
  let completedCount = 0;
  let failedCount = 0;

  for (const item of items) {
    if (item.status === "QUEUED" || item.status === "RETRY_TOMORROW") {
      queuedCount += 1;
    } else if (item.status === "PROCESSING") {
      processingCount += 1;
    } else if (item.status === "COMPLETED") {
      completedCount += 1;
    } else if (item.status === "FAILED") {
      failedCount += 1;
    }
  }

  return {
    queuedCount,
    processingCount,
    completedCount,
    failedCount,
  };
}

export function sortQueueForDashboard(items: VideoQueueItem[]): VideoQueueItem[] {
  return [...items].sort((a, b) => {
    const aActive = ACTIVE_QUEUE_STATUSES.has(a.status);
    const bActive = ACTIVE_QUEUE_STATUSES.has(b.status);

    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }

    if (aActive && bActive) {
      if (a.queue_order !== b.queue_order) {
        return a.queue_order - b.queue_order;
      }
      const createdCmp = compareTimestampsAsc(a.created_at, b.created_at);
      if (createdCmp !== 0) {
        return createdCmp;
      }
      return a.id.localeCompare(b.id);
    }

    // Both are terminal items (COMPLETED or FAILED): processed_at DESC NULLS LAST, created_at DESC
    if (a.processed_at && b.processed_at) {
      const procCmp = compareTimestampsDesc(a.processed_at, b.processed_at);
      if (procCmp !== 0) {
        return procCmp;
      }
    } else if (a.processed_at && !b.processed_at) {
      return -1;
    } else if (!a.processed_at && b.processed_at) {
      return 1;
    }

    const createdDesc = compareTimestampsDesc(a.created_at, b.created_at);
    if (createdDesc !== 0) {
      return createdDesc;
    }
    return a.id.localeCompare(b.id);
  });
}

function normalizeClipSourceInfo(raw: unknown): ClipSourceInfo | null {
  const candidate = Array.isArray(raw) ? (raw[0] ?? null) : raw;
  if (!candidate || typeof candidate !== "object") {
    return null;
  }

  const record = candidate as Record<string, unknown>;
  if (
    typeof record.youtube_url !== "string" ||
    typeof record.youtube_video_id !== "string"
  ) {
    return null;
  }

  return {
    title: typeof record.title === "string" ? record.title : null,
    youtube_url: record.youtube_url,
    youtube_video_id: record.youtube_video_id,
  };
}

function normalizeClipRow(raw: Record<string, unknown>): ClipItem {
  const targetPlatforms = Array.isArray(raw.target_platforms)
    ? raw.target_platforms.filter((p): p is string => typeof p === "string")
    : [];
  const publishResults =
    raw.publish_results &&
    typeof raw.publish_results === "object" &&
    !Array.isArray(raw.publish_results)
      ? (raw.publish_results as Record<string, unknown>)
      : {};

  return {
    id: String(raw.id),
    queue_id: String(raw.queue_id),
    start_time: Number(raw.start_time),
    end_time: Number(raw.end_time),
    r2_object_key: String(raw.r2_object_key),
    clean_r2_object_key:
      typeof raw.clean_r2_object_key === "string"
        ? raw.clean_r2_object_key
        : null,
    video_url: String(raw.video_url),
    subtitle_segments: Array.isArray(raw.subtitle_segments)
      ? (raw.subtitle_segments as ClipItem["subtitle_segments"])
      : [],
    hook_text: typeof raw.hook_text === "string" ? raw.hook_text : null,
    yt_title: typeof raw.yt_title === "string" ? raw.yt_title : null,
    yt_description:
      typeof raw.yt_description === "string" ? raw.yt_description : null,
    tiktok_caption:
      typeof raw.tiktok_caption === "string" ? raw.tiktok_caption : null,
    ig_caption: typeof raw.ig_caption === "string" ? raw.ig_caption : null,
    validation_status: raw.validation_status as ClipValidationStatus,
    target_platforms: targetPlatforms,
    publish_results: publishResults,
    tiktok_post_settings:
      raw.tiktok_post_settings &&
      typeof raw.tiktok_post_settings === "object" &&
      !Array.isArray(raw.tiktok_post_settings)
        ? (raw.tiktok_post_settings as TikTokPostSettings)
        : null,
    scheduled_at:
      typeof raw.scheduled_at === "string" ? raw.scheduled_at : null,
    validated_at:
      typeof raw.validated_at === "string" ? raw.validated_at : null,
    views_count: typeof raw.views_count === "number" ? raw.views_count : 0,
    likes_count: typeof raw.likes_count === "number" ? raw.likes_count : 0,
    comments_count:
      typeof raw.comments_count === "number" ? raw.comments_count : 0,
    last_synced_at:
      typeof raw.last_synced_at === "string" ? raw.last_synced_at : null,
    created_at: String(raw.created_at),
    video_queue: normalizeClipSourceInfo(raw.video_queue),
  };
}

export class SupabaseWebRepository implements WebRepository {
  constructor(private readonly client: SupabaseClient) {}

  async listQueue(): Promise<VideoQueueItem[]> {
    const { data, error } = await this.client
      .from("video_queue")
      .select("*")
      .order("queue_order", { ascending: true });

    if (error) {
      throw new Error(`Gagal memuat antrean video: ${error.message}`);
    }

    return sortQueueForDashboard((data ?? []) as VideoQueueItem[]);
  }

  async enqueueVideo(input: EnqueueVideoInput): Promise<VideoQueueItem> {
    const { data: existingRows, error: existingError } = await this.client
      .from("video_queue")
      .select("*")
      .eq("youtube_video_id", input.youtubeVideoId)
      .limit(1);

    if (existingError) {
      throw new Error(`Gagal memeriksa duplikasi antrean: ${existingError.message}`);
    }

    if (existingRows && existingRows.length > 0) {
      throw new DuplicateVideoError(existingRows[0] as VideoQueueItem);
    }

    const resolvedTitle =
      input.title !== undefined
        ? input.title
        : input.fetchTitle
          ? await input.fetchTitle(input.youtubeUrl)
          : null;

    const { data: insertedRows, error: insertError } = await this.client
      .from("video_queue")
      .insert({
        youtube_url: input.youtubeUrl,
        youtube_video_id: input.youtubeVideoId,
        title: resolvedTitle,
        status: "QUEUED",
      })
      .select("*");

    if (insertError) {
      if ((insertError as { code?: string }).code === "23505") {
        const { data: raceRows } = await this.client
          .from("video_queue")
          .select("*")
          .eq("youtube_video_id", input.youtubeVideoId)
          .limit(1);
        if (raceRows && raceRows.length > 0) {
          throw new DuplicateVideoError(raceRows[0] as VideoQueueItem);
        }
      }
      throw new Error(`Gagal menambahkan video ke antrean: ${insertError.message}`);
    }

    if (!insertedRows || insertedRows.length === 0) {
      throw new Error("Gagal menambahkan video ke antrean: tidak ada data yang dikembalikan.");
    }

    return insertedRows[0] as VideoQueueItem;
  }

  async reorderQueueItem(
    id: string,
    direction: QueueReorderDirection,
  ): Promise<VideoQueueItem[]> {
    const { data: targetRows, error: targetError } = await this.client
      .from("video_queue")
      .select("*")
      .eq("id", id)
      .limit(1);

    if (targetError) {
      throw new Error(`Gagal membaca item antrean: ${targetError.message}`);
    }

    if (!targetRows || targetRows.length === 0) {
      throw new NotFoundError("Item antrean tidak ditemukan.");
    }

    const target = targetRows[0] as VideoQueueItem;
    if (!REORDERABLE_QUEUE_STATUSES.has(target.status)) {
      throw new QueueConflictError(
        `Item dengan status ${target.status} tidak dapat diubah urutannya.`,
      );
    }

    const { data: reorderableRows, error: listError } = await this.client
      .from("video_queue")
      .select("*")
      .in("status", ["QUEUED", "RETRY_TOMORROW"])
      .order("queue_order", { ascending: true });

    if (listError) {
      throw new Error(`Gagal memuat daftar antrean aktif: ${listError.message}`);
    }

    const reorderable = [...((reorderableRows ?? []) as VideoQueueItem[])].sort(
      (a, b) => {
        if (a.queue_order !== b.queue_order) {
          return a.queue_order - b.queue_order;
        }
        const createdCmp = compareTimestampsAsc(a.created_at, b.created_at);
        if (createdCmp !== 0) {
          return createdCmp;
        }
        return a.id.localeCompare(b.id);
      },
    );

    const hasDuplicateOrder = reorderable.some(
      (item, idx) => idx > 0 && item.queue_order <= reorderable[idx - 1].queue_order,
    );

    if (hasDuplicateOrder && reorderable.length > 0) {
      const baseOrder = Math.max(1, reorderable[0].queue_order);
      for (let idx = 0; idx < reorderable.length; idx += 1) {
        const desiredOrder = baseOrder + idx;
        if (reorderable[idx].queue_order !== desiredOrder) {
          const { error: normError } = await this.client
            .from("video_queue")
            .update({ queue_order: desiredOrder })
            .eq("id", reorderable[idx].id);
          if (normError) {
            throw new Error(
              `Gagal menormalisasi urutan antrean: ${normError.message}`,
            );
          }
          reorderable[idx] = { ...reorderable[idx], queue_order: desiredOrder };
        }
      }
    }

    const currentIndex = reorderable.findIndex((item) => item.id === id);
    if (currentIndex === -1) {
      return this.listQueue();
    }

    const neighborIndex =
      direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (neighborIndex < 0 || neighborIndex >= reorderable.length) {
      return this.listQueue();
    }

    const currentItem = reorderable[currentIndex];
    const neighborItem = reorderable[neighborIndex];

    const { error: errA } = await this.client
      .from("video_queue")
      .update({ queue_order: neighborItem.queue_order })
      .eq("id", currentItem.id);
    if (errA) {
      throw new Error(`Gagal memperbarui urutan antrean: ${errA.message}`);
    }

    const { error: errB } = await this.client
      .from("video_queue")
      .update({ queue_order: currentItem.queue_order })
      .eq("id", neighborItem.id);
    if (errB) {
      throw new Error(`Gagal memperbarui urutan tetangga antrean: ${errB.message}`);
    }

    return this.listQueue();
  }

  async deleteQueueItem(id: string): Promise<void> {
    const { data: targetRows, error: targetError } = await this.client
      .from("video_queue")
      .select("*")
      .eq("id", id)
      .limit(1);

    if (targetError) {
      throw new Error(`Gagal membaca item antrean: ${targetError.message}`);
    }

    if (!targetRows || targetRows.length === 0) {
      throw new NotFoundError("Item antrean tidak ditemukan.");
    }

    const target = targetRows[0] as VideoQueueItem;
    if (target.status === "PROCESSING") {
      throw new QueueConflictError(
        "Item yang sedang diproses (PROCESSING) tidak dapat dihapus.",
      );
    }

    const { error: deleteError } = await this.client
      .from("video_queue")
      .delete()
      .eq("id", id);

    if (deleteError) {
      throw new Error(`Gagal menghapus item antrean: ${deleteError.message}`);
    }
  }

  async getQueuePauseState(): Promise<QueuePauseState> {
    const { data, error } = await this.client
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", "queue_paused")
      .limit(1);

    if (error) {
      throw new Error(`Gagal membaca status pause antrean: ${error.message}`);
    }

    if (!data || data.length === 0) {
      return { isPaused: false, updatedAt: null };
    }

    const row = data[0] as { value?: unknown; updated_at?: unknown };
    const value =
      row.value && typeof row.value === "object" && !Array.isArray(row.value)
        ? (row.value as Record<string, unknown>)
        : null;

    return {
      isPaused: Boolean(value?.paused),
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    };
  }

  async hasProcessedQueueSince(isoTimestamp: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("video_queue")
      .select("id")
      .gte("processed_at", isoTimestamp)
      .limit(1);

    if (error) {
      throw new Error(
        `Gagal memeriksa riwayat proses antrean hari ini: ${error.message}`,
      );
    }

    return Boolean(data && data.length > 0);
  }

  async setQueuePaused(paused: boolean): Promise<QueuePauseState> {
    const updatedAt = new Date().toISOString();
    const { data, error } = await this.client
      .from("app_settings")
      .upsert(
        {
          key: "queue_paused",
          value: { paused },
          updated_at: updatedAt,
        },
        { onConflict: "key" },
      )
      .select("value, updated_at");

    if (error) {
      throw new Error(`Gagal memperbarui status pause antrean: ${error.message}`);
    }

    const row = data?.[0] as { value?: unknown; updated_at?: unknown } | undefined;
    const value =
      row?.value && typeof row.value === "object" && !Array.isArray(row.value)
        ? (row.value as Record<string, unknown>)
        : null;

    return {
      isPaused: value ? Boolean(value.paused) : paused,
      updatedAt:
        typeof row?.updated_at === "string" ? row.updated_at : updatedAt,
    };
  }

  async getTikTokOAuthTokens(): Promise<TikTokStoredOAuthTokens | null> {
    const { data, error } = await this.client
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", "tiktok_oauth_tokens")
      .limit(1);

    if (error) {
      throw new Error(
        `Gagal membaca token OAuth TikTok dari Supabase: ${error.message}`,
      );
    }

    if (!data || data.length === 0) {
      return null;
    }

    const row = data[0] as { value?: unknown; updated_at?: unknown };
    const value =
      row.value && typeof row.value === "object" && !Array.isArray(row.value)
        ? (row.value as Record<string, unknown>)
        : null;
    const refreshToken =
      typeof value?.refresh_token === "string"
        ? value.refresh_token.trim()
        : "";
    if (!refreshToken) {
      return null;
    }

    return {
      refreshToken,
      accessToken:
        typeof value?.access_token === "string" && value.access_token.trim()
          ? value.access_token.trim()
          : null,
      accessTokenExpiresAt:
        typeof value?.access_token_expires_at === "string"
          ? value.access_token_expires_at
          : null,
      openId: typeof value?.open_id === "string" ? value.open_id : null,
      scope: typeof value?.scope === "string" ? value.scope : null,
      refreshExpiresIn:
        typeof value?.refresh_expires_in === "number"
          ? value.refresh_expires_in
          : null,
      updatedAt:
        typeof row.updated_at === "string"
          ? row.updated_at
          : typeof value?.updated_at === "string"
            ? value.updated_at
            : null,
    };
  }

  async saveTikTokOAuthTokens(input: {
    refreshToken: string;
    accessToken?: string | null;
    accessTokenExpiresAt?: string | null;
    openId?: string | null;
    scope?: string | null;
    refreshExpiresIn?: number | null;
  }): Promise<void> {
    const updatedAt = new Date().toISOString();
    const valuePayload: Record<string, unknown> = {
      refresh_token: input.refreshToken.trim(),
      updated_at: updatedAt,
    };
    if (input.accessToken) valuePayload.access_token = input.accessToken.trim();
    if (input.accessTokenExpiresAt) {
      valuePayload.access_token_expires_at = input.accessTokenExpiresAt;
    }
    if (input.openId) valuePayload.open_id = input.openId;
    if (input.scope) valuePayload.scope = input.scope;
    if (typeof input.refreshExpiresIn === "number") {
      valuePayload.refresh_expires_in = input.refreshExpiresIn;
    }

    const { error } = await this.client.from("app_settings").upsert(
      {
        key: "tiktok_oauth_tokens",
        value: valuePayload,
        updated_at: updatedAt,
      },
      { onConflict: "key" },
    );

    if (error) {
      throw new Error(
        `Gagal menyimpan token OAuth TikTok ke Supabase: ${error.message}`,
      );
    }
  }

  async listClips(
    status?: ClipValidationStatus | readonly ClipValidationStatus[],
  ): Promise<ClipItem[]> {
    let query = this.client
      .from("clips")
      .select("*, video_queue(title, youtube_url, youtube_video_id)");

    if (Array.isArray(status)) {
      if (status.length === 0) {
        return [];
      }
      query = query.in("validation_status", [...status]);
    } else if (typeof status === "string") {
      query = query.eq("validation_status", status);
    }

    const { data, error } = await query.order("created_at", {
      ascending: false,
    });

    if (error) {
      throw new Error(`Gagal memuat daftar klip: ${error.message}`);
    }

    return ((data ?? []) as Record<string, unknown>[]).map(normalizeClipRow);
  }

  async getClip(id: string): Promise<ClipItem | null> {
    const { data, error } = await this.client
      .from("clips")
      .select("*, video_queue(title, youtube_url, youtube_video_id)")
      .eq("id", id)
      .limit(1);

    if (error) {
      throw new Error(`Gagal membaca data klip: ${error.message}`);
    }

    if (!data || data.length === 0) {
      return null;
    }

    return normalizeClipRow(data[0] as Record<string, unknown>);
  }

  async updateClip(id: string, patch: ClipUpdatePatch): Promise<ClipItem> {
    const { data, error } = await this.client
      .from("clips")
      .update(patch)
      .eq("id", id)
      .select("*, video_queue(title, youtube_url, youtube_video_id)");

    if (error) {
      throw new Error(`Gagal memperbarui data klip: ${error.message}`);
    }

    if (!data || data.length === 0) {
      throw new NotFoundError("Klip tidak ditemukan.");
    }

    return normalizeClipRow(data[0] as Record<string, unknown>);
  }

  async recordSubtitleEditLearning(input: {
    clipId: string;
    channelId: string | null;
    beforeText: string;
    afterText: string;
    replacements: Array<{ wrong: string; right: string }>;
    autoApplyThreshold?: number;
  }): Promise<void> {
    if (input.replacements.length === 0) return;
    const threshold = Math.max(1, input.autoApplyThreshold ?? 2);

    const { error: logErr } = await this.client.from("subtitle_edit_logs").insert({
      clip_id: input.clipId,
      channel_id: input.channelId,
      before_text: input.beforeText,
      after_text: input.afterText,
      replacements: input.replacements,
    });
    if (logErr) {
      throw new Error(`Gagal menyimpan log edit subtitle: ${logErr.message}`);
    }

    const nowIso = new Date().toISOString();
    for (const repl of input.replacements) {
      const wrong = repl.wrong.trim();
      const right = repl.right.trim();
      if (!wrong || !right || wrong === right) continue;
      const scope: SubtitleCorrectionScope = "GLOBAL";

      const { data: existing } = await this.client
        .from("subtitle_corrections")
        .select("*")
        .eq("scope", scope)
        .is("channel_id", null)
        .ilike("wrong_text", wrong)
        .limit(1);

      const row = existing?.[0] as SubtitleCorrectionItem | undefined;
      if (row) {
        const nextCount = Math.max(1, Number(row.occurrence_count || 0) + 1);
        const shouldAutoApply = row.auto_apply_rule || nextCount >= threshold;
        await this.client
          .from("subtitle_corrections")
          .update({
            correct_text: right,
            occurrence_count: nextCount,
            auto_apply_rule: shouldAutoApply,
            last_seen_at: nowIso,
          })
          .eq("id", row.id);
      } else {
        await this.client.from("subtitle_corrections").insert({
          scope,
          channel_id: null,
          wrong_text: wrong.toLowerCase(),
          correct_text: right,
          occurrence_count: 1,
          is_active: true,
          auto_apply_rule: threshold <= 1,
          source: "LEARNED",
          last_seen_at: nowIso,
        });
      }
    }
  }

  async listSubtitleCorrections(filter?: {
    scope?: SubtitleCorrectionScope;
    channelId?: string | null;
  }): Promise<SubtitleCorrectionItem[]> {
    let query = this.client
      .from("subtitle_corrections")
      .select("*")
      .order("occurrence_count", { ascending: false })
      .order("last_seen_at", { ascending: false });
    if (filter?.scope) {
      query = query.eq("scope", filter.scope);
    }
    if (filter?.channelId) {
      query = query.eq("channel_id", filter.channelId);
    }
    const { data, error } = await query;
    if (error) {
      throw new Error(`Gagal memuat kamus pembelajaran subtitle: ${error.message}`);
    }
    return (data ?? []) as SubtitleCorrectionItem[];
  }

  async createSubtitleCorrection(input: {
    scope: SubtitleCorrectionScope;
    channel_id: string | null;
    wrong_text: string;
    correct_text: string;
    auto_apply_rule?: boolean;
  }): Promise<SubtitleCorrectionItem> {
    const normalizedChannelId = input.scope === "CHANNEL" ? input.channel_id : null;
    const { data, error } = await this.client
      .from("subtitle_corrections")
      .insert({
        scope: input.scope,
        channel_id: normalizedChannelId,
        wrong_text: input.wrong_text.trim().toLowerCase(),
        correct_text: input.correct_text.trim(),
        occurrence_count: 1,
        is_active: true,
        auto_apply_rule: Boolean(input.auto_apply_rule ?? true),
        source: "MANUAL",
        last_seen_at: new Date().toISOString(),
      })
      .select("*")
      .limit(1);
    if (error) {
      throw new Error(`Gagal menambah aturan subtitle: ${error.message}`);
    }
    if (!data || data.length === 0) {
      throw new Error("Aturan subtitle gagal disimpan.");
    }
    return data[0] as SubtitleCorrectionItem;
  }

  async updateSubtitleCorrection(
    id: string,
    patch: Partial<Pick<SubtitleCorrectionItem, "correct_text" | "is_active" | "auto_apply_rule" | "scope" | "channel_id">>,
  ): Promise<SubtitleCorrectionItem> {
    const cleanPatch: Record<string, unknown> = { ...patch };
    if (cleanPatch.scope === "GLOBAL") {
      cleanPatch.channel_id = null;
    }
    const { data, error } = await this.client
      .from("subtitle_corrections")
      .update(cleanPatch)
      .eq("id", id)
      .select("*")
      .limit(1);
    if (error) {
      throw new Error(`Gagal memperbarui aturan subtitle: ${error.message}`);
    }
    if (!data || data.length === 0) {
      throw new NotFoundError("Aturan subtitle tidak ditemukan.");
    }
    return data[0] as SubtitleCorrectionItem;
  }

  async deleteSubtitleCorrection(id: string): Promise<void> {
    const { error } = await this.client
      .from("subtitle_corrections")
      .delete()
      .eq("id", id);
    if (error) {
      throw new Error(`Gagal menghapus aturan subtitle: ${error.message}`);
    }
  }

  async listSubtitleEditLogs(limit = 20): Promise<SubtitleEditLogItem[]> {
    const { data, error } = await this.client
      .from("subtitle_edit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(Math.max(1, Math.min(100, limit)));
    if (error) {
      throw new Error(`Gagal memuat riwayat edit subtitle: ${error.message}`);
    }
    return (data ?? []) as SubtitleEditLogItem[];
  }

  async getSubtitleLearningStats(): Promise<SubtitleLearningStats> {
    const [rulesRes, logsRes, clipsRes] = await Promise.all([
      this.client.from("subtitle_corrections").select("is_active, auto_apply_rule"),
      this.client.from("subtitle_edit_logs").select("id", { count: "exact", head: true }),
      this.client.from("clips").select("subtitle_edit_count"),
    ]);

    const rules = (rulesRes.data ?? []) as Array<{ is_active?: boolean; auto_apply_rule?: boolean }>;
    const activeRules = rules.filter((r) => Boolean(r.is_active)).length;
    const autoApplyRules = rules.filter((r) => Boolean(r.is_active && r.auto_apply_rule)).length;
    const clips = (clipsRes.data ?? []) as Array<{ subtitle_edit_count?: number }>;
    const totalEdits = clips.reduce((acc, c) => acc + Number(c.subtitle_edit_count ?? 0), 0);
    const avgEditsPerClip = clips.length > 0 ? Number((totalEdits / clips.length).toFixed(2)) : 0;

    return {
      totalRules: rules.length,
      activeRules,
      autoApplyRules,
      totalEditLogs: logsRes.count ?? 0,
      avgEditsPerClip,
    };
  }
}

export function createSupabaseWebRepository(
  cfg: Pick<WebEnv, "supabaseUrl" | "supabaseServiceRoleKey"> = getWebEnv(),
): SupabaseWebRepository {
  const supabaseUrl = cfg.supabaseUrl?.trim() ?? "";
  const supabaseServiceRoleKey = cfg.supabaseServiceRoleKey?.trim() ?? "";

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error("Supabase belum dikonfigurasi.");
  }

  const client = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return new SupabaseWebRepository(client);
}
