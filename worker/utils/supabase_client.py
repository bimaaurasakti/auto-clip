from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

from supabase import create_client

from worker.ai_pipeline.schemas import CuratedClip, StageResult
from worker.config import Settings

DEFAULT_TARGET_PLATFORMS = ["youtube", "tiktok", "instagram"]


class SupabaseRepoError(RuntimeError):
    """Raised when a Supabase repository query or mutation fails."""


def _utc_now(now: datetime | None = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


class SupabaseRepository:
    """Service-role repository wrapper around Supabase PostgreSQL tables."""

    def __init__(self, client: Any) -> None:
        if client is None:
            raise ValueError("Supabase client instance is required.")
        self._client = client

    @classmethod
    def from_settings(cls, settings: Settings, *, client: Any = None) -> SupabaseRepository:
        """Create a SupabaseRepository using SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."""
        if client is not None:
            return cls(client)
        if not settings.has_supabase_config:
            raise ValueError("Incomplete Supabase configuration in Settings.")
        sb_client = create_client(
            settings.supabase_url or "",
            settings.supabase_service_role_key or "",
        )
        return cls(sb_client)

    def _run(self, label: str, fn) -> Any:
        try:
            return fn()
        except SupabaseRepoError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise SupabaseRepoError(f"Supabase {label} failed: {exc}") from exc

    def pick_next_queue_item(
        self,
        *,
        retry_cooldown_hours: int = 0,
        max_retries: int = 3,
        now: datetime | None = None,
    ) -> dict[str, Any] | None:
        """Select the next eligible video_queue row in strict FIFO order without skipping retries."""
        del retry_cooldown_hours, now

        def _query() -> dict[str, Any] | None:
            resp = (
                self._client.table("video_queue")
                .select("*")
                .in_("status", ["QUEUED", "RETRY_TOMORROW"])
                .order("queue_order", desc=False)
                .order("created_at", desc=False)
                .execute()
            )
            for row in resp.data or []:
                if row.get("status") == "QUEUED":
                    return row
                if int(row.get("retry_count") or 0) < max_retries:
                    return row
            return None

        return self._run("pick_next_queue_item", _query)

    def mark_queue_processing(
        self,
        queue_id: str,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Transition a queue item to PROCESSING."""
        current = _utc_now(now)

        def _update() -> dict[str, Any]:
            resp = (
                self._client.table("video_queue")
                .update({"status": "PROCESSING", "processed_at": current.isoformat()})
                .eq("id", queue_id)
                .execute()
            )
            if not resp.data:
                raise SupabaseRepoError(f"Queue item '{queue_id}' not found.")
            return resp.data[0]

        return self._run("mark_queue_processing", _update)

    def claim_next_queue_item(
        self,
        *,
        retry_cooldown_hours: int = 12,
        max_retries: int = 3,
        now: datetime | None = None,
    ) -> dict[str, Any] | None:
        """Pick and optimistically transition the next eligible queue item to PROCESSING."""
        current = _utc_now(now)
        candidate = self.pick_next_queue_item(
            retry_cooldown_hours=retry_cooldown_hours,
            max_retries=max_retries,
            now=current,
        )
        if not candidate:
            return None

        def _claim() -> dict[str, Any] | None:
            resp = (
                self._client.table("video_queue")
                .update({"status": "PROCESSING", "processed_at": current.isoformat()})
                .eq("id", candidate["id"])
                .in_("status", ["QUEUED", "RETRY_TOMORROW"])
                .execute()
            )
            return resp.data[0] if resp.data else None

        return self._run("claim_next_queue_item", _claim)

    def enqueue_video(
        self,
        *,
        youtube_url: str,
        youtube_video_id: str,
        title: str | None = None,
    ) -> dict[str, Any]:
        """Insert a video into video_queue or return the existing row if duplicate video ID."""
        def _enqueue() -> dict[str, Any]:
            existing = (
                self._client.table("video_queue")
                .select("*")
                .eq("youtube_video_id", youtube_video_id)
                .limit(1)
                .execute()
            )
            if existing.data:
                return existing.data[0]

            payload: dict[str, Any] = {
                "youtube_url": youtube_url,
                "youtube_video_id": youtube_video_id,
                "status": "QUEUED",
            }
            if title is not None:
                payload["title"] = title
            inserted = self._client.table("video_queue").insert(payload).execute()
            return inserted.data[0]

        return self._run("enqueue_video", _enqueue)

    def list_existing_video_ids(self, *, page_size: int = 1000) -> set[str]:
        """Return all youtube_video_id values currently in video_queue using pagination."""
        safe_page_size = max(1, int(page_size))

        def _list() -> set[str]:
            ids: set[str] = set()
            start = 0
            while True:
                end = start + safe_page_size - 1
                resp = (
                    self._client.table("video_queue")
                    .select("youtube_video_id")
                    .range(start, end)
                    .execute()
                )
                rows = list(resp.data or [])
                for row in rows:
                    vid = str(row.get("youtube_video_id") or "").strip()
                    if vid:
                        ids.add(vid)
                if len(rows) < safe_page_size:
                    break
                start += safe_page_size
            return ids

        return self._run("list_existing_video_ids", _list)

    def enqueue_videos_batch(
        self,
        videos: Sequence[dict[str, str]],
        *,
        chunk_size: int = 200,
    ) -> int:
        """Batch-insert pre-filtered, ordered video entries into video_queue."""
        if not videos:
            return 0
        safe_chunk_size = max(1, int(chunk_size))

        def _insert_batches() -> int:
            total = 0
            for idx in range(0, len(videos), safe_chunk_size):
                chunk = videos[idx : idx + safe_chunk_size]
                payloads: list[dict[str, Any]] = []
                for item in chunk:
                    payload: dict[str, Any] = {
                        "youtube_url": item["youtube_url"],
                        "youtube_video_id": item["youtube_video_id"],
                        "status": "QUEUED",
                    }
                    title = item.get("title")
                    if title:
                        payload["title"] = title
                    payloads.append(payload)
                resp = self._client.table("video_queue").insert(payloads).execute()
                total += len(resp.data or [])
            return total

        return self._run("enqueue_videos_batch", _insert_batches)

    def mark_queue_completed(
        self,
        queue_id: str,
        *,
        title: str | None = None,
        channel_id: str | None = None,
        channel_name: str | None = None,
        error_log: str | None = None,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Mark a queue item COMPLETED after >= 1 valid clip is persisted."""
        payload: dict[str, Any] = {
            "status": "COMPLETED",
            "processed_at": _utc_now(now).isoformat(),
            "error_log": error_log,
        }
        if title is not None:
            payload["title"] = title
        if channel_id is not None:
            payload["channel_id"] = channel_id
        if channel_name is not None:
            payload["channel_name"] = channel_name

        def _update() -> dict[str, Any]:
            resp = self._client.table("video_queue").update(payload).eq("id", queue_id).execute()
            if not resp.data:
                raise SupabaseRepoError(f"Queue item '{queue_id}' not found.")
            return resp.data[0]

        return self._run("mark_queue_completed", _update)

    def mark_queue_retry_or_failed(
        self,
        queue_id: str,
        *,
        current_retry_count: int,
        error_log: str,
        max_retries: int = 3,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Transition a queue item to RETRY_TOMORROW or FAILED once retry_count >= max_retries."""
        next_retry = max(0, current_retry_count) + 1
        new_status = "FAILED" if next_retry >= max_retries else "RETRY_TOMORROW"
        payload = {
            "status": new_status,
            "retry_count": next_retry,
            "error_log": error_log,
            "processed_at": _utc_now(now).isoformat(),
        }

        def _update() -> dict[str, Any]:
            resp = self._client.table("video_queue").update(payload).eq("id", queue_id).execute()
            if not resp.data:
                raise SupabaseRepoError(f"Queue item '{queue_id}' not found.")
            return resp.data[0]

        return self._run("mark_queue_retry_or_failed", _update)

    def mark_queue_failed(
        self,
        queue_id: str,
        *,
        error_log: str,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Mark a queue item permanently FAILED due to a fatal error."""
        payload = {
            "status": "FAILED",
            "error_log": error_log,
            "processed_at": _utc_now(now).isoformat(),
        }

        def _update() -> dict[str, Any]:
            resp = self._client.table("video_queue").update(payload).eq("id", queue_id).execute()
            if not resp.data:
                raise SupabaseRepoError(f"Queue item '{queue_id}' not found.")
            return resp.data[0]

        return self._run("mark_queue_failed", _update)

    def mark_queue_skipped(
        self,
        queue_id: str,
        *,
        title: str | None = None,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Mark a queue item SKIPPED when no viable viral clips meet the quality gate."""
        payload: dict[str, Any] = {
            "status": "SKIPPED",
            "error_log": reason,
            "processed_at": _utc_now(now).isoformat(),
        }
        if title is not None:
            payload["title"] = title

        def _update() -> dict[str, Any]:
            resp = self._client.table("video_queue").update(payload).eq("id", queue_id).execute()
            if not resp.data:
                raise SupabaseRepoError(f"Queue item '{queue_id}' not found.")
            return resp.data[0]

        return self._run("mark_queue_skipped", _update)

    def insert_clip(
        self,
        *,
        queue_id: str,
        clip: CuratedClip,
        r2_object_key: str,
        video_url: str,
        clean_r2_object_key: str | None = None,
        thumbnail_url: str | None = None,
        thumbnail_r2_object_key: str | None = None,
        cover_timestamp_ms: int | None = None,
        subtitle_segments: Sequence[dict[str, Any]] | None = None,
        raw_subtitle_segments: Sequence[dict[str, Any]] | None = None,
        validation_status: str = "PENDING_REVIEW",
        target_platforms: Sequence[str] | None = None,
    ) -> dict[str, Any]:
        """Persist a CuratedClip and its Cloudflare R2 URL into the clips table."""
        payload: dict[str, Any] = {
            "queue_id": queue_id,
            "start_time": clip.start_time,
            "end_time": clip.end_time,
            "r2_object_key": r2_object_key,
            "video_url": video_url,
            "hook_text": clip.hook_text,
            "yt_title": clip.yt_title,
            "yt_description": clip.yt_description,
            "tiktok_caption": clip.tiktok_caption,
            "ig_caption": clip.ig_caption,
            "validation_status": validation_status,
            "target_platforms": list(target_platforms) if target_platforms is not None else list(DEFAULT_TARGET_PLATFORMS),
            "subtitle_segments": list(subtitle_segments) if subtitle_segments is not None else [],
        }
        if raw_subtitle_segments is not None:
            payload["raw_subtitle_segments"] = list(raw_subtitle_segments)
        if clean_r2_object_key is not None:
            payload["clean_r2_object_key"] = clean_r2_object_key
        if thumbnail_url is not None:
            payload["thumbnail_url"] = thumbnail_url
        if thumbnail_r2_object_key is not None:
            payload["thumbnail_r2_object_key"] = thumbnail_r2_object_key
        if cover_timestamp_ms is not None:
            payload["cover_timestamp_ms"] = cover_timestamp_ms
        return self.insert_clip_record(payload)

    def get_subtitle_memory(
        self,
        channel_id: str | None = None,
        *,
        few_shot_limit: int = 10,
    ) -> dict[str, Any]:
        """Fetch active Global + Per-Channel subtitle corrections and recent edit examples."""
        def _query() -> dict[str, Any]:
            rules_query = (
                self._client.table("subtitle_corrections")
                .select("*")
                .eq("is_active", True)
                .order("occurrence_count", desc=True)
                .limit(200)
            )
            if channel_id:
                rules_query = rules_query.or_(f"scope.eq.GLOBAL,channel_id.eq.{channel_id}")
            else:
                rules_query = rules_query.eq("scope", "GLOBAL")
            rules_resp = rules_query.execute()

            few_shot_examples: list[dict[str, str]] = []
            if few_shot_limit > 0:
                logs_query = (
                    self._client.table("subtitle_edit_logs")
                    .select("replacements,channel_id,created_at")
                    .order("created_at", desc=True)
                    .limit(max(20, few_shot_limit * 2))
                )
                logs_resp = logs_query.execute()
                rows = list(logs_resp.data or [])
                if channel_id:
                    rows.sort(key=lambda r: (0 if r.get("channel_id") == channel_id else 1))
                seen: set[tuple[str, str]] = set()
                for row in rows:
                    for repl in row.get("replacements") or []:
                        if not isinstance(repl, dict):
                            continue
                        wrong = str(repl.get("wrong") or "").strip()
                        right = str(repl.get("right") or "").strip()
                        if not wrong or not right or wrong == right:
                            continue
                        key = (wrong.lower(), right.lower())
                        if key in seen:
                            continue
                        seen.add(key)
                        few_shot_examples.append({"wrong": wrong, "right": right})
                        if len(few_shot_examples) >= few_shot_limit:
                            break
                    if len(few_shot_examples) >= few_shot_limit:
                        break

            return {
                "rules": list(rules_resp.data or []),
                "few_shot_examples": few_shot_examples,
            }

        return self._run("get_subtitle_memory", _query)

    def insert_clip_record(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Insert a raw clip dictionary into the clips table."""
        def _insert() -> dict[str, Any]:
            resp = self._client.table("clips").insert(payload).execute()
            return resp.data[0]

        return self._run("insert_clip_record", _insert)

    def get_queue_item(self, queue_id: str) -> dict[str, Any] | None:
        """Fetch a single video_queue row by UUID."""
        def _get() -> dict[str, Any] | None:
            resp = self._client.table("video_queue").select("*").eq("id", queue_id).limit(1).execute()
            return resp.data[0] if resp.data else None

        return self._run("get_queue_item", _get)

    def is_queue_paused(self) -> bool:
        """Return True if global auto-clipping queue is paused in app_settings."""
        def _query() -> bool:
            resp = (
                self._client.table("app_settings")
                .select("value")
                .eq("key", "queue_paused")
                .limit(1)
                .execute()
            )
            if not resp.data:
                return False
            val = resp.data[0].get("value")
            if isinstance(val, dict):
                return bool(val.get("paused", False))
            return False

        return self._run("is_queue_paused", _query)

    def get_tiktok_refresh_token(self) -> str | None:
        """Return latest persisted TikTok refresh_token from app_settings, or None."""
        def _query() -> str | None:
            resp = (
                self._client.table("app_settings")
                .select("value")
                .eq("key", "tiktok_oauth_tokens")
                .limit(1)
                .execute()
            )
            if not resp.data:
                return None
            val = resp.data[0].get("value")
            if isinstance(val, dict):
                token = str(val.get("refresh_token") or "").strip()
                return token or None
            return None

        return self._run("get_tiktok_refresh_token", _query)

    def save_tiktok_oauth_tokens(
        self,
        *,
        refresh_token: str,
        open_id: str | None = None,
        scope: str | None = None,
        refresh_expires_in: int | None = None,
    ) -> dict[str, Any]:
        """Persist rotated TikTok OAuth refresh_token inside app_settings."""
        normalized_token = refresh_token.strip()
        if not normalized_token:
            raise ValueError("refresh_token must be non-empty.")

        updated_at = datetime.now(timezone.utc).isoformat()
        value_payload: dict[str, Any] = {
            "refresh_token": normalized_token,
            "updated_at": updated_at,
        }
        if open_id:
            value_payload["open_id"] = str(open_id)
        if scope:
            value_payload["scope"] = str(scope)
        if refresh_expires_in is not None:
            value_payload["refresh_expires_in"] = int(refresh_expires_in)

        def _upsert() -> dict[str, Any]:
            resp = (
                self._client.table("app_settings")
                .upsert(
                    {
                        "key": "tiktok_oauth_tokens",
                        "value": value_payload,
                        "updated_at": updated_at,
                    },
                    on_conflict="key",
                )
                .execute()
            )
            return resp.data[0]["value"] if resp.data and isinstance(resp.data[0].get("value"), dict) else value_payload

        return self._run("save_tiktok_oauth_tokens", _upsert)

    def get_clip(self, clip_id: str) -> dict[str, Any] | None:
        """Fetch a single clip row by UUID."""
        def _get() -> dict[str, Any] | None:
            resp = self._client.table("clips").select("*").eq("id", clip_id).limit(1).execute()
            return resp.data[0] if resp.data else None

        return self._run("get_clip", _get)

    def update_clip(self, clip_id: str, updates: dict[str, Any]) -> dict[str, Any]:
        """Update fields on a clip row."""
        def _update() -> dict[str, Any]:
            resp = self._client.table("clips").update(updates).eq("id", clip_id).execute()
            if not resp.data:
                raise SupabaseRepoError(f"Clip '{clip_id}' not found.")
            return resp.data[0]

        return self._run("update_clip", _update)

    def insert_ai_log(
        self,
        *,
        queue_id: str | None,
        model_name: str,
        stage: str,
        prompt_tokens: int | None,
        output_tokens: int | None,
        status: str,
    ) -> dict[str, Any]:
        """Insert a single AI token usage record into ai_logs."""
        payload = {
            "queue_id": queue_id,
            "model_name": model_name,
            "stage": stage,
            "prompt_tokens": prompt_tokens,
            "output_tokens": output_tokens,
            "status": status,
        }

        def _insert() -> dict[str, Any]:
            resp = self._client.table("ai_logs").insert(payload).execute()
            return resp.data[0]

        return self._run("insert_ai_log", _insert)

    def insert_ai_logs_from_results(
        self,
        queue_id: str | None,
        stage_results: Sequence[StageResult[Any]],
        *,
        status: str = "SUCCESS",
    ) -> list[dict[str, Any]]:
        """Batch-insert StageResult token usage metrics into ai_logs."""
        if not stage_results:
            return []

        rows = [
            {
                "queue_id": queue_id,
                "model_name": res.model_name,
                "stage": res.stage,
                "prompt_tokens": res.prompt_tokens,
                "output_tokens": res.output_tokens,
                "status": status,
            }
            for res in stage_results
        ]

        def _insert() -> list[dict[str, Any]]:
            resp = self._client.table("ai_logs").insert(rows).execute()
            return list(resp.data or [])

        return self._run("insert_ai_logs_from_results", _insert)

    def list_active_monitored_channels(self) -> list[dict[str, Any]]:
        """Return all active rows from monitored_channels ordered by last_checked_at."""
        def _list() -> list[dict[str, Any]]:
            resp = (
                self._client.table("monitored_channels")
                .select("*")
                .eq("is_active", True)
                .order("last_checked_at", desc=False)
                .execute()
            )
            return list(resp.data or [])

        return self._run("list_active_monitored_channels", _list)

    def mark_channel_checked(
        self,
        channel_id: str,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Update last_checked_at timestamp on a monitored_channels row."""
        current = _utc_now(now).isoformat()

        def _update() -> dict[str, Any]:
            resp = (
                self._client.table("monitored_channels")
                .update({"last_checked_at": current})
                .eq("channel_id", channel_id)
                .execute()
            )
            return resp.data[0] if resp.data else {"channel_id": channel_id, "last_checked_at": current}

        return self._run("mark_channel_checked", _update)

    def list_due_scheduled_clips(
        self,
        *,
        now: datetime | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Return scheduled clips whose scheduled_at timestamp is due for publishing."""
        now_iso = _utc_now(now).isoformat()

        def _query() -> list[dict[str, Any]]:
            resp = (
                self._client.table("clips")
                .select("*")
                .in_("validation_status", ["PUBLISHING", "PARTIAL_FAILED"])
                .lte("scheduled_at", now_iso)
                .order("scheduled_at", desc=False)
                .limit(limit)
                .execute()
            )
            return [row for row in (resp.data or []) if row.get("scheduled_at") is not None]

        return self._run("list_due_scheduled_clips", _query)

    def list_scheduled_timestamps(
        self,
        *,
        now: datetime | None = None,
    ) -> list[str]:
        """Return upcoming scheduled_at ISO strings from active/published clips."""
        now_iso = _utc_now(now).isoformat()

        def _query() -> list[str]:
            resp = (
                self._client.table("clips")
                .select("scheduled_at")
                .in_("validation_status", ["PENDING_REVIEW", "PUBLISHING", "PARTIAL_FAILED", "PUBLISHED"])
                .gte("scheduled_at", now_iso)
                .execute()
            )
            return [str(row["scheduled_at"]) for row in (resp.data or []) if row.get("scheduled_at")]

        return self._run("list_scheduled_timestamps", _query)

    def list_published_clips_for_analytics(self, *, limit: int = 100) -> list[dict[str, Any]]:
        """Return PUBLISHED clips ordered by most recent for weekly analytics syncing."""
        def _query() -> list[dict[str, Any]]:
            resp = (
                self._client.table("clips")
                .select("*")
                .eq("validation_status", "PUBLISHED")
                .order("created_at", desc=True)
                .limit(limit)
                .execute()
            )
            return list(resp.data or [])

        return self._run("list_published_clips_for_analytics", _query)

    def update_clip_analytics(
        self,
        clip_id: str,
        *,
        views_count: int,
        likes_count: int,
        comments_count: int,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Persist aggregated performance metrics and last_synced_at for a clip."""
        payload = {
            "views_count": max(0, int(views_count)),
            "likes_count": max(0, int(likes_count)),
            "comments_count": max(0, int(comments_count)),
            "last_synced_at": _utc_now(now).isoformat(),
        }
        return self.update_clip(clip_id, payload)

    def get_top_performing_clips(
        self,
        *,
        limit: int = 5,
        min_views: int = 1,
    ) -> list[dict[str, Any]]:
        """Fetch top-performing PUBLISHED clips ordered by views_count DESC for few-shot curation."""
        safe_limit = max(1, min(10, int(limit)))

        def _query() -> list[dict[str, Any]]:
            resp = (
                self._client.table("clips")
                .select("*")
                .eq("validation_status", "PUBLISHED")
                .gte("views_count", max(0, int(min_views)))
                .order("views_count", desc=True)
                .limit(safe_limit)
                .execute()
            )
            return list(resp.data or [])

        return self._run("get_top_performing_clips", _query)

    def get_negative_feedback_clips(
        self,
        *,
        limit: int = 3,
        min_age_days: int = 7,
        exclude_ids: Sequence[str] | None = None,
        now: datetime | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch recent REJECTED clips and settled low-view PUBLISHED clips as Stage 3 anti-examples."""
        safe_limit = max(1, min(10, int(limit)))
        excluded = {str(cid) for cid in (exclude_ids or ()) if cid}
        cutoff_iso = (_utc_now(now) - timedelta(days=max(1, int(min_age_days)))).isoformat()

        def _query() -> list[dict[str, Any]]:
            rejected_resp = (
                self._client.table("clips")
                .select("*")
                .eq("validation_status", "REJECTED")
                .order("created_at", desc=True)
                .limit(safe_limit)
                .execute()
            )
            low_pub_resp = (
                self._client.table("clips")
                .select("*")
                .eq("validation_status", "PUBLISHED")
                .lte("created_at", cutoff_iso)
                .order("views_count", desc=False)
                .limit(safe_limit * 2)
                .execute()
            )

            combined: list[dict[str, Any]] = []
            seen: set[str] = set(excluded)

            for row in rejected_resp.data or []:
                rid = str(row.get("id") or "")
                if rid and rid in seen:
                    continue
                if rid:
                    seen.add(rid)
                combined.append(row)
                if len(combined) >= safe_limit:
                    return combined

            for row in low_pub_resp.data or []:
                if not row.get("last_synced_at"):
                    continue
                rid = str(row.get("id") or "")
                if rid and rid in seen:
                    continue
                if rid:
                    seen.add(rid)
                combined.append(row)
                if len(combined) >= safe_limit:
                    break

            return combined

        return self._run("get_negative_feedback_clips", _query)
