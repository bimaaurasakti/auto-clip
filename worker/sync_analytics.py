from __future__ import annotations

import argparse
import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any

import httpx

from worker.config import Settings, load_settings
from worker.publishers.models import http_client_scope
from worker.publishers.tiktok_api import resolve_tiktok_access_token
from worker.publishers.youtube_shorts import refresh_youtube_access_token
from worker.utils.supabase_client import SupabaseRepository

YOUTUBE_VIDEOS_API_URL = "https://www.googleapis.com/youtube/v3/videos"
TIKTOK_VIDEO_QUERY_URL = "https://open.tiktokapis.com/v2/video/query/"


def _non_neg_int(value: Any) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def fetch_youtube_statistics(
    video_ids: Sequence[str],
    *,
    settings: Settings,
    http_client: httpx.Client | None = None,
) -> dict[str, dict[str, int]]:
    """Fetch view, like, and comment counts for YouTube Shorts via Data API v3."""
    unique_ids = list(dict.fromkeys(str(v).strip() for v in video_ids if str(v).strip()))
    if not unique_ids or not settings.has_youtube_publish_config:
        return {}

    stats: dict[str, dict[str, int]] = {}
    with http_client_scope(http_client, timeout=30.0) as client:
        access_token = refresh_youtube_access_token(client, settings)
        for idx in range(0, len(unique_ids), 50):
            batch = unique_ids[idx : idx + 50]
            resp = client.get(
                YOUTUBE_VIDEOS_API_URL,
                headers={"Authorization": f"Bearer {access_token}"},
                params={"part": "statistics", "id": ",".join(batch)},
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"YouTube statistics fetch failed ({resp.status_code})")
            for item in resp.json().get("items") or []:
                vid = str(item.get("id") or "").strip()
                if not vid:
                    continue
                raw = item.get("statistics") or {}
                stats[vid] = {
                    "views": _non_neg_int(raw.get("viewCount")),
                    "likes": _non_neg_int(raw.get("likeCount")),
                    "comments": _non_neg_int(raw.get("commentCount")),
                }
    return stats


def fetch_instagram_statistics(
    media_ids: Sequence[str],
    *,
    settings: Settings,
    http_client: httpx.Client | None = None,
) -> dict[str, dict[str, int]]:
    """Best-effort fetch of Instagram Reels plays, likes, and comments via Graph API."""
    unique_ids = list(dict.fromkeys(str(v).strip() for v in media_ids if str(v).strip()))
    if not unique_ids or not settings.has_instagram_publish_config:
        return {}

    base_url = settings.ig_graph_base_url.rstrip("/")
    token = settings.ig_access_token or ""
    stats: dict[str, dict[str, int]] = {}

    with http_client_scope(http_client, timeout=30.0) as client:
        for media_id in unique_ids:
            try:
                resp = client.get(
                    f"{base_url}/{media_id}",
                    params={"fields": "like_count,comments_count", "access_token": token},
                )
                if resp.status_code >= 400:
                    continue
                body = resp.json()
                plays = 0
                try:
                    ins_resp = client.get(
                        f"{base_url}/{media_id}/insights",
                        params={"metric": "plays", "access_token": token},
                    )
                    if ins_resp.status_code < 400:
                        for entry in ins_resp.json().get("data") or []:
                            values = entry.get("values") or []
                            if values:
                                plays = _non_neg_int(values[0].get("value"))
                                break
                except Exception:  # noqa: BLE001
                    plays = 0

                stats[media_id] = {
                    "views": plays,
                    "likes": _non_neg_int(body.get("like_count")),
                    "comments": _non_neg_int(body.get("comments_count")),
                }
            except Exception:  # noqa: BLE001
                continue
    return stats


def fetch_tiktok_statistics(
    video_ids: Sequence[str],
    *,
    settings: Settings,
    http_client: httpx.Client | None = None,
) -> dict[str, dict[str, int]]:
    """Best-effort fetch of TikTok video views, likes, and comments via Video Query API v2."""
    unique_ids = list(dict.fromkeys(str(v).strip() for v in video_ids if str(v).strip()))
    if not unique_ids or not settings.has_tiktok_publish_config:
        return {}

    stats: dict[str, dict[str, int]] = {}

    with http_client_scope(http_client, timeout=30.0) as client:
        try:
            access_token = resolve_tiktok_access_token(settings, client=client)
        except Exception:
            return {}
        headers = {
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json; charset=UTF-8",
        }
        for idx in range(0, len(unique_ids), 20):
            batch = unique_ids[idx : idx + 20]
            try:
                resp = client.post(
                    TIKTOK_VIDEO_QUERY_URL,
                    headers=headers,
                    params={"fields": "id,view_count,like_count,comment_count"},
                    json={"filters": {"video_ids": batch}},
                )
                if resp.status_code >= 400:
                    continue
                videos = (resp.json().get("data") or {}).get("videos") or []
                for video in videos:
                    vid = str(video.get("id") or "").strip()
                    if not vid:
                        continue
                    stats[vid] = {
                        "views": _non_neg_int(video.get("view_count")),
                        "likes": _non_neg_int(video.get("like_count")),
                        "comments": _non_neg_int(video.get("comment_count")),
                    }
            except Exception:  # noqa: BLE001
                continue
    return stats


def run_sync_analytics(
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    limit: int = 100,
    http_client: httpx.Client | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Pull platform analytics for PUBLISHED clips and aggregate counts in Supabase."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    clips = sb_repo.list_published_clips_for_analytics(limit=limit)
    if not clips:
        return {
            "status": "IDLE",
            "clips_scanned": 0,
            "clips_updated": 0,
            "platform_counts": {"youtube": 0, "instagram": 0, "tiktok": 0},
            "errors": [],
        }

    platform_ids: dict[str, list[str]] = {"youtube": [], "instagram": [], "tiktok": []}
    for clip in clips:
        results = clip.get("publish_results") or {}
        if not isinstance(results, dict):
            continue
        for platform in ("youtube", "instagram", "tiktok"):
            entry = results.get(platform)
            if not isinstance(entry, dict):
                continue
            if str(entry.get("status") or "").upper() != "PUBLISHED":
                continue
            ext_id = str(entry.get("external_id") or "").strip()
            if ext_id:
                platform_ids[platform].append(ext_id)

    fetched: dict[str, dict[str, dict[str, int]]] = {
        "youtube": {},
        "instagram": {},
        "tiktok": {},
    }
    errors: list[str] = []

    for platform, fetcher in (
        ("youtube", fetch_youtube_statistics),
        ("instagram", fetch_instagram_statistics),
        ("tiktok", fetch_tiktok_statistics),
    ):
        if not platform_ids[platform]:
            continue
        try:
            fetched[platform] = fetcher(
                platform_ids[platform],
                settings=settings,
                http_client=http_client,
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{platform}: {exc}")

    clips_updated = 0
    for clip in clips:
        results = clip.get("publish_results") or {}
        if not isinstance(results, dict):
            continue

        total_views = 0
        total_likes = 0
        total_comments = 0
        matched_any = False

        for platform in ("youtube", "instagram", "tiktok"):
            entry = results.get(platform)
            if not isinstance(entry, dict):
                continue
            if str(entry.get("status") or "").upper() != "PUBLISHED":
                continue
            ext_id = str(entry.get("external_id") or "").strip()
            stat = fetched[platform].get(ext_id)
            if stat is not None:
                matched_any = True
                total_views += stat.get("views", 0)
                total_likes += stat.get("likes", 0)
                total_comments += stat.get("comments", 0)

        if not matched_any:
            continue

        sb_repo.update_clip_analytics(
            str(clip["id"]),
            views_count=total_views,
            likes_count=total_likes,
            comments_count=total_comments,
            now=now,
        )
        clips_updated += 1

    return {
        "status": "COMPLETED",
        "clips_scanned": len(clips),
        "clips_updated": clips_updated,
        "platform_counts": {k: len(v) for k, v in fetched.items()},
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AutoClip Weekly Analytics Sync")
    parser.add_argument("--limit", type=int, default=100, help="Maximum PUBLISHED clips to sync")
    args = parser.parse_args(argv)

    settings = load_settings(require_gemini_key=False, require_cloud=True)
    result = run_sync_analytics(settings=settings, limit=max(1, args.limit))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
