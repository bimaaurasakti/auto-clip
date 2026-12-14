from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from typing import Any

import httpx

from worker.config import Settings
from worker.publishers.models import (
    PublishPlatformResult,
    extract_http_error,
    http_client_scope,
)


def publish_instagram_reel(
    clip: Mapping[str, Any],
    *,
    settings: Settings,
    http_client: httpx.Client | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.monotonic,
) -> PublishPlatformResult:
    """Publish a Reel via Instagram Graph API by pulling the public R2 video URL."""
    if not settings.has_instagram_publish_config:
        return PublishPlatformResult.failed(
            "instagram",
            "Missing Instagram Graph API config (IG_USER_ID / IG_ACCESS_TOKEN).",
        )

    video_url = str(clip.get("video_url") or "").strip()
    if not video_url:
        return PublishPlatformResult.failed("instagram", "Clip missing public video_url for Instagram.")

    base_url = settings.ig_graph_base_url.rstrip("/")
    ig_user_id = settings.ig_user_id or ""
    access_token = settings.ig_access_token or ""
    caption = str(clip.get("ig_caption") or clip.get("hook_text") or "").strip()

    try:
        with http_client_scope(http_client, timeout=60.0) as client:
            media_payload: dict[str, Any] = {
                "media_type": "REELS",
                "video_url": video_url,
                "caption": caption,
                "share_to_feed": "true",
                "access_token": access_token,
            }
            cover_ms = clip.get("cover_timestamp_ms")
            if cover_ms is not None:
                media_payload["thumb_offset"] = str(max(0, int(cover_ms)))
            create_resp = client.post(
                f"{base_url}/{ig_user_id}/media",
                data=media_payload,
            )
            if create_resp.status_code >= 400:
                return PublishPlatformResult.failed(
                    "instagram",
                    f"Instagram container creation failed ({extract_http_error(create_resp)})",
                )

            creation_id = create_resp.json().get("id")
            if not creation_id:
                return PublishPlatformResult.failed(
                    "instagram",
                    "Instagram container creation response missing id.",
                )

            deadline = clock_fn() + settings.ig_poll_timeout_sec
            while True:
                status_resp = client.get(
                    f"{base_url}/{creation_id}",
                    params={"fields": "status_code,status", "access_token": access_token},
                )
                if status_resp.status_code >= 400:
                    return PublishPlatformResult.failed(
                        "instagram",
                        f"Instagram status check failed ({extract_http_error(status_resp)})",
                    )

                status_body = status_resp.json()
                status_code = str(status_body.get("status_code") or "").upper()
                if status_code == "FINISHED":
                    break
                if status_code in {"ERROR", "EXPIRED"}:
                    detail = status_body.get("status") or status_code
                    return PublishPlatformResult.failed(
                        "instagram",
                        f"Instagram container processing failed ({status_code}: {detail})",
                    )
                if clock_fn() >= deadline:
                    return PublishPlatformResult.failed(
                        "instagram",
                        f"Instagram container processing timed out after {settings.ig_poll_timeout_sec}s.",
                    )
                sleep_fn(settings.ig_poll_interval_sec)

            publish_resp = client.post(
                f"{base_url}/{ig_user_id}/media_publish",
                data={"creation_id": creation_id, "access_token": access_token},
            )
            if publish_resp.status_code >= 400:
                return PublishPlatformResult.failed(
                    "instagram",
                    f"Instagram media_publish failed ({extract_http_error(publish_resp)})",
                )

            media_id = publish_resp.json().get("id")
            if not media_id:
                return PublishPlatformResult.failed(
                    "instagram",
                    "Instagram media_publish response missing id.",
                )

            permalink: str | None = None
            permalink_resp = client.get(
                f"{base_url}/{media_id}",
                params={"fields": "permalink", "access_token": access_token},
            )
            if permalink_resp.status_code < 400:
                permalink = permalink_resp.json().get("permalink")

            return PublishPlatformResult.success(
                "instagram",
                external_id=str(media_id),
                url=str(permalink) if permalink else None,
            )
    except Exception as exc:  # noqa: BLE001
        return PublishPlatformResult.failed("instagram", str(exc))
