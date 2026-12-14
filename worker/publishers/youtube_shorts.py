from __future__ import annotations

import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import httpx

from worker.config import Settings
from worker.publishers.models import (
    PublishPlatformResult,
    extract_http_error,
    http_client_scope,
)
from worker.utils.scheduler import format_rfc3339_utc

OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
YOUTUBE_RESUMABLE_UPLOAD_URL = (
    "https://www.googleapis.com/upload/youtube/v3/videos"
    "?uploadType=resumable&part=snippet,status"
)
YOUTUBE_THUMBNAIL_SET_URL = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set"
VALID_PRIVACY_STATUSES = {"private", "unlisted", "public"}


def _build_shorts_title(raw_title: str) -> str:
    base = " ".join(raw_title.split()).strip() or "AutoClip Short"
    if "#shorts" not in base.lower():
        suffix = " #Shorts"
        max_base = 100 - len(suffix)
        base = f"{base[:max_base].rstrip()}{suffix}"
    return base[:100]


def refresh_youtube_access_token(client: httpx.Client, settings: Settings) -> str:
    resp = client.post(
        OAUTH_TOKEN_URL,
        data={
            "client_id": settings.yt_client_id or "",
            "client_secret": settings.yt_client_secret or "",
            "refresh_token": settings.yt_refresh_token or "",
            "grant_type": "refresh_token",
        },
    )
    if resp.status_code >= 400:
        raise RuntimeError(f"YouTube OAuth2 refresh failed ({extract_http_error(resp)})")
    token = resp.json().get("access_token")
    if not token:
        raise RuntimeError("YouTube OAuth2 response missing access_token.")
    return str(token)


_refresh_access_token = refresh_youtube_access_token


def publish_youtube_short(
    clip: Mapping[str, Any],
    *,
    video_path: Path,
    settings: Settings,
    thumbnail_path: Path | None = None,
    http_client: httpx.Client | None = None,
) -> PublishPlatformResult:
    """Upload a vertical MP4 clip to YouTube Shorts using OAuth2 refresh + resumable upload."""
    if not settings.has_youtube_publish_config:
        return PublishPlatformResult.failed(
            "youtube",
            "Missing YouTube OAuth2 config (YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN).",
        )
    if not video_path.exists() or not video_path.is_file():
        return PublishPlatformResult.failed("youtube", f"Video file not found: {video_path}")

    video_bytes = video_path.read_bytes()
    if not video_bytes:
        return PublishPlatformResult.failed("youtube", f"Video file is empty: {video_path}")

    title = _build_shorts_title(str(clip.get("yt_title") or clip.get("hook_text") or "AutoClip Short"))
    description = str(clip.get("yt_description") or clip.get("hook_text") or "").strip()
    privacy = (
        settings.yt_privacy_status
        if settings.yt_privacy_status in VALID_PRIVACY_STATUSES
        else "private"
    )

    status_payload: dict[str, Any] = {
        "privacyStatus": privacy,
        "selfDeclaredMadeForKids": False,
    }
    scheduled_at = clip.get("scheduled_at")
    if scheduled_at:
        # YouTube Data API v3 requires privacyStatus='private' whenever publishAt is supplied.
        status_payload["privacyStatus"] = "private"
        status_payload["publishAt"] = format_rfc3339_utc(scheduled_at)

    metadata = {
        "snippet": {
            "title": title,
            "description": description,
            "categoryId": "22",
        },
        "status": status_payload,
    }

    try:
        with http_client_scope(http_client, timeout=120.0) as client:
            access_token = _refresh_access_token(client, settings)
            init_resp = client.post(
                YOUTUBE_RESUMABLE_UPLOAD_URL,
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "X-Upload-Content-Length": str(len(video_bytes)),
                    "X-Upload-Content-Type": "video/mp4",
                },
                json=metadata,
            )
            if init_resp.status_code >= 400:
                return PublishPlatformResult.failed(
                    "youtube",
                    f"YouTube upload init failed ({extract_http_error(init_resp)})",
                )

            upload_url = init_resp.headers.get("location")
            if not upload_url:
                return PublishPlatformResult.failed(
                    "youtube",
                    "YouTube resumable upload response missing Location header.",
                )

            upload_resp = client.put(
                upload_url,
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(video_bytes)),
                },
                content=video_bytes,
            )
            if upload_resp.status_code >= 400:
                return PublishPlatformResult.failed(
                    "youtube",
                    f"YouTube video binary upload failed ({extract_http_error(upload_resp)})",
                )

            video_id = upload_resp.json().get("id")
            if not video_id:
                return PublishPlatformResult.failed(
                    "youtube",
                    "YouTube upload succeeded without returning a video id.",
                )

            if thumbnail_path is not None and thumbnail_path.exists() and thumbnail_path.is_file():
                thumb_bytes = thumbnail_path.read_bytes()
                if thumb_bytes:
                    try:
                        thumb_resp = client.post(
                            YOUTUBE_THUMBNAIL_SET_URL,
                            params={"videoId": str(video_id)},
                            headers={
                                "Authorization": f"Bearer {access_token}",
                                "Content-Type": "image/jpeg",
                                "Content-Length": str(len(thumb_bytes)),
                            },
                            content=thumb_bytes,
                        )
                        if thumb_resp.status_code >= 400:
                            print(
                                f"[youtube] Warning: thumbnails.set skipped ({extract_http_error(thumb_resp)})",
                                file=sys.stderr,
                            )
                    except Exception as thumb_exc:  # noqa: BLE001
                        print(f"[youtube] Warning: thumbnails.set failed: {thumb_exc}", file=sys.stderr)

            return PublishPlatformResult.success(
                "youtube",
                external_id=str(video_id),
                url=f"https://youtube.com/shorts/{video_id}",
            )
    except Exception as exc:  # noqa: BLE001
        return PublishPlatformResult.failed("youtube", str(exc))
