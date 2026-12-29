export const QUEUE_STATUSES = [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "SKIPPED",
  "FAILED",
  "RETRY_TOMORROW",
] as const;

export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export const CLIP_VALIDATION_STATUSES = [
  "PENDING_REVIEW",
  "PUBLISHING",
  "PARTIAL_FAILED",
  "PUBLISHED",
  "REJECTED",
] as const;

export type ClipValidationStatus = (typeof CLIP_VALIDATION_STATUSES)[number];

export const PUBLISH_PLATFORMS = ["youtube", "tiktok", "instagram"] as const;

export type PublishPlatform = (typeof PUBLISH_PLATFORMS)[number];

export type PlatformPublishStatus =
  | "PUBLISHED"
  | "FAILED"
  | "SKIPPED"
  | "SCHEDULED";

export interface PlatformPublishResult {
  status: PlatformPublishStatus;
  external_id: string | null;
  url: string | null;
  error: string | null;
  updated_at: string | null;
}

export interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

export interface SubtitleSegment {
  start: number;
  end: number;
  words: SubtitleWord[];
}

export interface ClipUpdatePatch {
  start_time?: number;
  end_time?: number;
  yt_title?: string | null;
  yt_description?: string | null;
  tiktok_caption?: string | null;
  ig_caption?: string | null;
  target_platforms?: string[];
  publish_results?: Record<string, unknown>;
  scheduled_at?: string | null;
  validation_status?: ClipValidationStatus;
  validated_at?: string | null;
  subtitle_segments?: SubtitleSegment[];
  raw_subtitle_segments?: SubtitleSegment[];
  subtitle_edit_count?: number;
}

export interface VideoQueueItem {
  id: string;
  youtube_url: string;
  youtube_video_id: string;
  title: string | null;
  queue_order: number;
  status: QueueStatus;
  retry_count: number;
  error_log: string | null;
  created_at: string;
  processed_at: string | null;
}

export interface ClipSourceInfo {
  title: string | null;
  youtube_url: string;
  youtube_video_id: string;
  channel_id?: string | null;
  channel_name?: string | null;
}

export interface ClipItem {
  id: string;
  queue_id: string;
  start_time: number;
  end_time: number;
  r2_object_key: string;
  clean_r2_object_key?: string | null;
  video_url: string;
  thumbnail_url?: string | null;
  thumbnail_r2_object_key?: string | null;
  cover_timestamp_ms?: number | null;
  subtitle_segments?: SubtitleSegment[];
  raw_subtitle_segments?: SubtitleSegment[];
  subtitle_edit_count?: number;
  hook_text: string | null;
  yt_title: string | null;
  yt_description: string | null;
  tiktok_caption: string | null;
  ig_caption: string | null;
  validation_status: ClipValidationStatus;
  target_platforms: string[];
  publish_results: Record<string, unknown>;
  scheduled_at: string | null;
  validated_at: string | null;
  views_count: number;
  likes_count: number;
  comments_count: number;
  last_synced_at: string | null;
  created_at: string;
  video_queue?: ClipSourceInfo | null;
}

export interface QueueSummary {
  queuedCount: number;
  processingCount: number;
  completedCount: number;
  failedCount: number;
}

export interface QueuePauseState {
  isPaused: boolean;
  updatedAt: string | null;
}

export type SubtitleCorrectionScope = "GLOBAL" | "CHANNEL";
export type SubtitleCorrectionSource = "LEARNED" | "MANUAL";

export interface SubtitleCorrectionItem {
  id: string;
  scope: SubtitleCorrectionScope;
  channel_id: string | null;
  wrong_text: string;
  correct_text: string;
  occurrence_count: number;
  is_active: boolean;
  auto_apply_rule: boolean;
  source: SubtitleCorrectionSource;
  last_seen_at: string;
  created_at: string;
}

export interface SubtitleEditLogItem {
  id: string;
  clip_id: string;
  channel_id: string | null;
  before_text: string;
  after_text: string;
  replacements: Array<{ wrong: string; right: string }>;
  created_at: string;
}

export interface SubtitleLearningStats {
  totalRules: number;
  activeRules: number;
  autoApplyRules: number;
  totalEditLogs: number;
  avgEditsPerClip: number;
}
