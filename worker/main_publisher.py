from __future__ import annotations

import argparse
import json
import shutil
import sys
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

from worker.config import Settings, load_settings
from worker.publishers.instagram_reels import publish_instagram_reel
from worker.publishers.models import PublishPlatformResult, utc_now_iso
from worker.publishers.tiktok_api import publish_tiktok_video
from worker.publishers.youtube_shorts import publish_youtube_short
from worker.utils.r2_storage import R2Storage
from worker.utils.scheduler import format_rfc3339_utc, is_schedule_due, parse_iso_datetime
from worker.utils.supabase_client import DEFAULT_TARGET_PLATFORMS, SupabaseRepository

DONE_PLATFORM_STATUSES = {"PUBLISHED", "SKIPPED"}


def _normalize_target_platforms(raw: Any) -> list[str]:
    if not isinstance(raw, Sequence) or isinstance(raw, (str, bytes)):
        return list(DEFAULT_TARGET_PLATFORMS)
    normalized: list[str] = []
    for item in raw:
        name = str(item).strip().lower()
        if name and name not in normalized:
            normalized.append(name)
    return normalized or list(DEFAULT_TARGET_PLATFORMS)


def _publish_single_platform(
    platform: str,
    clip: Mapping[str, Any],
    *,
    local_video_path: Path | None,
    local_thumbnail_path: Path | None = None,
    settings: Settings,
    youtube_fn,
    instagram_fn,
    tiktok_fn,
    tiktok_token_loader=None,
    tiktok_token_saver=None,
) -> PublishPlatformResult:
    try:
        if platform == "youtube":
            if local_video_path is None:
                return PublishPlatformResult.failed("youtube", "Missing local video file for YouTube upload.")
            if local_thumbnail_path is not None:
                return youtube_fn(
                    clip,
                    video_path=local_video_path,
                    thumbnail_path=local_thumbnail_path,
                    settings=settings,
                )
            return youtube_fn(clip, video_path=local_video_path, settings=settings)
        if platform == "instagram":
            return instagram_fn(clip, settings=settings)
        if platform == "tiktok":
            if tiktok_fn is publish_tiktok_video and (tiktok_token_loader is not None or tiktok_token_saver is not None):
                return tiktok_fn(
                    clip,
                    settings=settings,
                    video_path=local_video_path,
                    token_loader=tiktok_token_loader,
                    token_saver=tiktok_token_saver,
                )
            return tiktok_fn(clip, settings=settings, video_path=local_video_path)
        return PublishPlatformResult.failed(platform, f"Unsupported publish platform: {platform}")
    except Exception as exc:  # noqa: BLE001
        return PublishPlatformResult.failed(platform, str(exc))


def _try_delete_r2(storage: R2Storage, r2_key: str) -> tuple[bool, str | None]:
    if not r2_key:
        return False, None
    try:
        storage.delete_object(r2_key)
        return True, None
    except Exception as exc:  # noqa: BLE001
        return False, str(exc)


def run_publisher(
    clip_id: str,
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    storage: R2Storage | None = None,
    now: datetime | None = None,
    youtube_fn=publish_youtube_short,
    instagram_fn=publish_instagram_reel,
    tiktok_fn=publish_tiktok_video,
) -> dict[str, Any]:
    """Publish a validated clip to its pending target platforms in parallel and clean up R2 on full success."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    r2_storage = storage or R2Storage.from_settings(settings)

    clip = sb_repo.get_clip(clip_id)
    if clip is None:
        raise ValueError(f"Clip '{clip_id}' not found.")

    current_status = str(clip.get("validation_status") or "")
    if current_status == "REJECTED":
        raise ValueError(f"Clip '{clip_id}' is REJECTED and cannot be published.")

    target_platforms = _normalize_target_platforms(clip.get("target_platforms"))
    existing_results: dict[str, Any] = dict(clip.get("publish_results") or {})
    r2_key = str(clip.get("r2_object_key") or "").strip()

    pending_platforms = [
        p
        for p in target_platforms
        if str((existing_results.get(p) or {}).get("status") or "").upper() != "PUBLISHED"
    ]

    if not pending_platforms:
        if current_status != "PUBLISHED":
            updates: dict[str, Any] = {"validation_status": "PUBLISHED"}
            if not clip.get("validated_at"):
                updates["validated_at"] = utc_now_iso()
            sb_repo.update_clip(clip_id, updates)
        r2_deleted, cleanup_error = _try_delete_r2(r2_storage, r2_key)
        return {
            "status": "PUBLISHED",
            "clip_id": clip_id,
            "target_platforms": target_platforms,
            "publish_results": existing_results,
            "r2_deleted": r2_deleted,
            "cleanup_error": cleanup_error,
        }

    scheduled_dt = parse_iso_datetime(clip.get("scheduled_at"))
    is_future_schedule = scheduled_dt is not None and not is_schedule_due(scheduled_dt, now=now)
    scheduled_iso = format_rfc3339_utc(scheduled_dt) if scheduled_dt is not None else None

    if is_future_schedule:
        runnable_now = [p for p in pending_platforms if p == "youtube"]
        deferred_platforms = [p for p in pending_platforms if p != "youtube"]
        clip_payload: dict[str, Any] = {**clip, "scheduled_at": scheduled_iso}
    else:
        runnable_now = list(pending_platforms)
        deferred_platforms = []
        clip_payload = {**clip, "scheduled_at": None}

    if current_status != "PUBLISHING":
        sb_repo.update_clip(clip_id, {"validation_status": "PUBLISHING"})

    needs_local_file = ("youtube" in runnable_now) or (
        "tiktok" in runnable_now and settings.tiktok_upload_source.upper() == "FILE_UPLOAD"
    )

    publish_work_dir = settings.work_dir / f"publish_{clip_id}"
    local_video_path: Path | None = None
    local_thumbnail_path: Path | None = None
    thumb_r2_key = str(clip.get("thumbnail_r2_object_key") or "").strip()

    try:
        if needs_local_file:
            if not r2_key:
                raise ValueError(f"Clip '{clip_id}' missing r2_object_key for media download.")
            local_video_path = r2_storage.download_mp4(r2_key, publish_work_dir / "clip.mp4")

        if "youtube" in runnable_now and thumb_r2_key:
            try:
                local_thumbnail_path = r2_storage.download_mp4(thumb_r2_key, publish_work_dir / "thumb.jpg")
            except Exception:  # noqa: BLE001
                local_thumbnail_path = None

        tiktok_token_loader = (
            sb_repo.get_tiktok_refresh_token
            if hasattr(sb_repo, "get_tiktok_refresh_token")
            else None
        )
        tiktok_token_saver = (
            (
                lambda bundle: sb_repo.save_tiktok_oauth_tokens(
                    refresh_token=str(bundle["refresh_token"]),
                    open_id=bundle.get("open_id"),
                    scope=bundle.get("scope"),
                    refresh_expires_in=bundle.get("refresh_expires_in"),
                )
            )
            if hasattr(sb_repo, "save_tiktok_oauth_tokens")
            else None
        )

        new_results: dict[str, PublishPlatformResult] = {}
        if runnable_now:
            with ThreadPoolExecutor(max_workers=min(3, len(runnable_now))) as pool:
                futures = {
                    platform: pool.submit(
                        _publish_single_platform,
                        platform,
                        clip_payload,
                        local_video_path=local_video_path,
                        local_thumbnail_path=local_thumbnail_path,
                        settings=settings,
                        youtube_fn=youtube_fn,
                        instagram_fn=instagram_fn,
                        tiktok_fn=tiktok_fn,
                        tiktok_token_loader=tiktok_token_loader,
                        tiktok_token_saver=tiktok_token_saver,
                    )
                    for platform in runnable_now
                }
                for platform, future in futures.items():
                    new_results[platform] = future.result()
    finally:
        shutil.rmtree(publish_work_dir, ignore_errors=True)

    deferred_entries: dict[str, Any] = {
        platform: {
            "status": "SCHEDULED",
            "external_id": None,
            "url": None,
            "error": None,
            "scheduled_for": scheduled_iso,
            "updated_at": utc_now_iso(),
        }
        for platform in deferred_platforms
    }

    merged_results: dict[str, Any] = {
        **existing_results,
        **deferred_entries,
        **{platform: res.to_json_dict() for platform, res in new_results.items()},
    }

    all_done = all(
        str((merged_results.get(p) or {}).get("status") or "").upper() in DONE_PLATFORM_STATUSES
        for p in target_platforms
    )
    has_runnable_failure = any(res.status == "FAILED" for res in new_results.values())

    if all_done:
        db_validation_status = "PUBLISHED"
        return_status = "PUBLISHED"
    elif has_runnable_failure or not deferred_platforms:
        db_validation_status = "PARTIAL_FAILED"
        return_status = "PARTIAL_FAILED"
    else:
        # Keep SQL CHECK-valid PUBLISHING while deferred platforms await scheduled_at.
        db_validation_status = "PUBLISHING"
        return_status = "SCHEDULED"

    update_payload: dict[str, Any] = {
        "validation_status": db_validation_status,
        "publish_results": merged_results,
    }
    if not clip.get("validated_at"):
        update_payload["validated_at"] = utc_now_iso()
    sb_repo.update_clip(clip_id, update_payload)

    r2_deleted = False
    cleanup_error: str | None = None
    if return_status == "PUBLISHED":
        r2_deleted, cleanup_error = _try_delete_r2(r2_storage, r2_key)
        if thumb_r2_key:
            _try_delete_r2(r2_storage, thumb_r2_key)

    return {
        "status": return_status,
        "clip_id": clip_id,
        "target_platforms": target_platforms,
        "publish_results": merged_results,
        "r2_deleted": r2_deleted,
        "cleanup_error": cleanup_error,
    }


def run_due_scheduled_publishers(
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    storage: R2Storage | None = None,
    now: datetime | None = None,
    youtube_fn=publish_youtube_short,
    instagram_fn=publish_instagram_reel,
    tiktok_fn=publish_tiktok_video,
) -> dict[str, Any]:
    """Process all scheduled clips whose scheduled_at timestamp has become due."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    r2_storage = storage or R2Storage.from_settings(settings)

    due_clips = sb_repo.list_due_scheduled_clips(now=now)
    if not due_clips:
        return {
            "status": "IDLE",
            "due_count": 0,
            "processed": [],
            "errors": [],
        }

    processed: list[dict[str, Any]] = []
    errors: list[str] = []
    all_ok = True

    for clip in due_clips:
        cid = str(clip["id"])
        try:
            res = run_publisher(
                cid,
                settings=settings,
                repo=sb_repo,
                storage=r2_storage,
                now=now,
                youtube_fn=youtube_fn,
                instagram_fn=instagram_fn,
                tiktok_fn=tiktok_fn,
            )
            processed.append(res)
            if res.get("status") not in {"PUBLISHED", "SCHEDULED"}:
                all_ok = False
        except Exception as exc:  # noqa: BLE001
            all_ok = False
            errors.append(f"{cid}: {exc}")

    return {
        "status": "COMPLETED" if not errors and all_ok else "PARTIAL_FAILED",
        "due_count": len(due_clips),
        "processed": processed,
        "errors": errors,
    }


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="AutoClip Multi-Platform Publisher")
    parser.add_argument("--clip-id", default=None, help="UUID of the clip in Supabase clips table")
    parser.add_argument(
        "--process-due",
        action="store_true",
        help="Process all due scheduled clips from Supabase",
    )
    args = parser.parse_args(argv)
    if not args.clip_id and not args.process_due:
        parser.error("Provide --clip-id <UUID> or --process-due.")
    return args


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    settings = load_settings(require_gemini_key=False, require_cloud=True)
    if args.process_due:
        result = run_due_scheduled_publishers(settings=settings)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get("status") in {"IDLE", "COMPLETED"} else 1

    result = run_publisher(args.clip_id, settings=settings)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("status") in {"PUBLISHED", "SCHEDULED"} else 1


if __name__ == "__main__":
    sys.exit(main())
