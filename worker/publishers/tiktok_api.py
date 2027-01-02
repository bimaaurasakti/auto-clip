from __future__ import annotations

import math
import sys
import time
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import httpx

from worker.config import Settings
from worker.publishers.models import (
    PublishPlatformResult,
    extract_http_error,
    http_client_scope,
)

TIKTOK_API_BASE = "https://open.tiktokapis.com/v2"
TIKTOK_OAUTH_TOKEN_URL = f"{TIKTOK_API_BASE}/oauth/token/"
TIKTOK_CREATOR_INFO_URL = f"{TIKTOK_API_BASE}/post/publish/creator_info/query/"
SINGLE_CHUNK_MAX_BYTES = 64 * 1024 * 1024
MULTI_CHUNK_SIZE_BYTES = 10 * 1024 * 1024


def query_tiktok_creator_info(
    client: httpx.Client,
    *,
    access_token: str,
) -> dict[str, Any]:
    """Query TikTok creator_info endpoint to inspect posting limits, duration cap, and interaction settings."""
    resp = client.post(
        TIKTOK_CREATOR_INFO_URL,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json; charset=UTF-8",
        },
        json={},
    )
    payload = _check_tiktok_envelope(resp, "creator_info")
    data = payload.get("data")
    return dict(data) if isinstance(data, Mapping) else {}


def refresh_tiktok_token_bundle(
    client: httpx.Client,
    *,
    client_key: str,
    client_secret: str,
    refresh_token: str,
) -> dict[str, Any]:
    """Exchange a TikTok OAuth2 refresh_token and return access + rotated refresh token fields."""
    resp = client.post(
        TIKTOK_OAUTH_TOKEN_URL,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        data={
            "client_key": client_key,
            "client_secret": client_secret,
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
        },
    )
    if resp.status_code >= 400:
        raise RuntimeError(f"TikTok token refresh failed ({extract_http_error(resp)})")
    payload = resp.json()
    if payload.get("error"):
        err_code = payload.get("error")
        err_desc = payload.get("error_description") or err_code
        raise RuntimeError(f"TikTok token refresh error ({err_code}: {err_desc})")
    access_token = str(payload.get("access_token") or "").strip()
    if not access_token:
        raise RuntimeError("TikTok token refresh response missing access_token.")
    rotated_refresh = str(payload.get("refresh_token") or "").strip() or None
    return {
        "access_token": access_token,
        "refresh_token": rotated_refresh,
        "open_id": str(payload["open_id"]).strip() if payload.get("open_id") else None,
        "scope": str(payload["scope"]).strip() if payload.get("scope") else None,
        "refresh_expires_in": payload.get("refresh_expires_in"),
    }


def refresh_tiktok_access_token(
    client: httpx.Client,
    *,
    client_key: str,
    client_secret: str,
    refresh_token: str,
) -> str:
    """Exchange a TikTok OAuth2 refresh_token for a fresh access_token."""
    return str(
        refresh_tiktok_token_bundle(
            client,
            client_key=client_key,
            client_secret=client_secret,
            refresh_token=refresh_token,
        )["access_token"]
    )


def resolve_tiktok_access_token(
    settings: Settings,
    *,
    client: httpx.Client,
    refresh_token_override: str | None = None,
    on_refresh_token: Callable[[dict[str, Any]], Any] | None = None,
) -> str:
    """Return a valid TikTok access token via OAuth refresh (persisting rotation) or static fallback."""
    effective_refresh_token = (refresh_token_override or "").strip() or settings.tiktok_refresh_token
    if settings.tiktok_client_key and settings.tiktok_client_secret and effective_refresh_token:
        bundle = refresh_tiktok_token_bundle(
            client,
            client_key=settings.tiktok_client_key,
            client_secret=settings.tiktok_client_secret,
            refresh_token=effective_refresh_token,
        )
        if bundle.get("refresh_token") and on_refresh_token is not None:
            try:
                on_refresh_token(bundle)
            except Exception as save_exc:  # noqa: BLE001
                print(
                    f"[tiktok] Warning: failed to persist rotated refresh_token: {save_exc}",
                    file=sys.stderr,
                )
        return str(bundle["access_token"])
    if settings.tiktok_access_token:
        return settings.tiktok_access_token
    raise RuntimeError(
        "Missing TikTok credentials (TIKTOK_REFRESH_TOKEN or TIKTOK_ACCESS_TOKEN)."
    )


def _check_tiktok_envelope(resp: httpx.Response, step: str) -> dict[str, Any]:
    if resp.status_code >= 400:
        raise RuntimeError(f"TikTok {step} failed ({extract_http_error(resp)})")
    payload = resp.json()
    err = payload.get("error") or {}
    code = err.get("code")
    if code and code != "ok":
        msg = err.get("message") or code
        raise RuntimeError(f"TikTok {step} error ({code}: {msg})")
    return payload


def _build_source_info(
    upload_source: str,
    *,
    video_path: Path | None,
    video_url: str,
) -> tuple[dict[str, Any], int]:
    if upload_source == "PULL_FROM_URL":
        if not video_url:
            raise ValueError("Clip missing video_url for TikTok PULL_FROM_URL.")
        return {"source": "PULL_FROM_URL", "video_url": video_url}, 0

    if upload_source != "FILE_UPLOAD":
        raise ValueError(f"Unsupported TIKTOK_UPLOAD_SOURCE: {upload_source}")

    if video_path is None or not video_path.exists() or not video_path.is_file():
        raise FileNotFoundError(f"Video file not found for TikTok upload: {video_path}")

    file_size = video_path.stat().st_size
    if file_size <= 0:
        raise ValueError(f"Video file is empty: {video_path}")

    if file_size <= SINGLE_CHUNK_MAX_BYTES:
        chunk_size = file_size
        total_chunks = 1
    else:
        chunk_size = MULTI_CHUNK_SIZE_BYTES
        total_chunks = math.ceil(file_size / chunk_size)

    return {
        "source": "FILE_UPLOAD",
        "video_size": file_size,
        "chunk_size": chunk_size,
        "total_chunk_count": total_chunks,
    }, chunk_size


def _upload_chunks(
    client: httpx.Client,
    *,
    upload_url: str,
    video_path: Path,
    file_size: int,
    chunk_size: int,
) -> None:
    with video_path.open("rb") as fh:
        offset = 0
        while offset < file_size:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            end = offset + len(chunk) - 1
            resp = client.put(
                upload_url,
                headers={
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(chunk)),
                    "Content-Range": f"bytes {offset}-{end}/{file_size}",
                },
                content=chunk,
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"TikTok chunk upload failed ({extract_http_error(resp)})")
            offset += len(chunk)


def publish_tiktok_video(
    clip: Mapping[str, Any],
    *,
    settings: Settings,
    video_path: Path | None = None,
    http_client: httpx.Client | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.monotonic,
    token_loader: Callable[[], str | None] | None = None,
    token_saver: Callable[[dict[str, Any]], Any] | None = None,
) -> PublishPlatformResult:
    """Upload a vertical MP4 clip to TikTok via Content Posting API v2 (inbox or direct)."""
    override_refresh = token_loader() if token_loader is not None else None
    has_runtime_oauth = bool(
        settings.tiktok_client_key
        and settings.tiktok_client_secret
        and (override_refresh or "").strip()
    )
    if not settings.has_tiktok_publish_config and not has_runtime_oauth:
        return PublishPlatformResult.failed(
            "tiktok",
            "Missing TikTok config (TIKTOK_CLIENT_KEY/SECRET/REFRESH_TOKEN or TIKTOK_ACCESS_TOKEN).",
        )

    post_mode = settings.tiktok_post_mode.lower()
    if post_mode not in {"inbox", "direct"}:
        return PublishPlatformResult.failed("tiktok", f"Unsupported TIKTOK_POST_MODE: {post_mode}")

    upload_source = settings.tiktok_upload_source.upper()
    video_url = str(clip.get("video_url") or "").strip()

    try:
        source_info, chunk_size = _build_source_info(
            upload_source,
            video_path=video_path,
            video_url=video_url,
        )

        raw_post_settings = clip.get("tiktok_post_settings")
        post_settings: Mapping[str, Any] | None = (
            raw_post_settings if isinstance(raw_post_settings, Mapping) else None
        )

        if post_mode == "direct" and post_settings is not None:
            selected_privacy = (
                str(post_settings.get("privacy_level") or settings.tiktok_privacy_level)
                .strip()
                .upper()
            )
            if bool(post_settings.get("brand_content_toggle")) and selected_privacy == "SELF_ONLY":
                return PublishPlatformResult.failed(
                    "tiktok",
                    "Branded content visibility cannot be set to private.",
                )

        with http_client_scope(http_client, timeout=120.0) as client:
            access_token = resolve_tiktok_access_token(
                settings,
                client=client,
                refresh_token_override=override_refresh,
                on_refresh_token=token_saver,
            )
            headers = {
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json; charset=UTF-8",
            }

            if post_mode == "inbox":
                init_url = f"{TIKTOK_API_BASE}/post/publish/inbox/video/init/"
                init_body: dict[str, Any] = {"source_info": source_info}
            else:
                init_url = f"{TIKTOK_API_BASE}/post/publish/video/init/"
                caption = str(clip.get("tiktok_caption") or clip.get("hook_text") or "").strip()[:2200]
                privacy_level = settings.tiktok_privacy_level
                post_info: dict[str, Any] = {
                    "title": caption,
                    "privacy_level": privacy_level,
                }

                if post_settings is not None:
                    creator_info = query_tiktok_creator_info(client, access_token=access_token)
                    max_duration = creator_info.get("max_video_post_duration_sec")
                    start_t = clip.get("start_time")
                    end_t = clip.get("end_time")
                    if (
                        isinstance(max_duration, (int, float))
                        and max_duration > 0
                        and isinstance(start_t, (int, float))
                        and isinstance(end_t, (int, float))
                        and (end_t - start_t) > max_duration
                    ):
                        return PublishPlatformResult.failed(
                            "tiktok",
                            f"Video duration ({round(end_t - start_t)}s) exceeds TikTok creator limit ({int(max_duration)}s).",
                        )

                    privacy_level = (
                        str(post_settings.get("privacy_level") or settings.tiktok_privacy_level)
                        .strip()
                        .upper()
                    )
                    allowed_privacies = creator_info.get("privacy_level_options")
                    if (
                        isinstance(allowed_privacies, list)
                        and allowed_privacies
                        and privacy_level not in [str(p).upper() for p in allowed_privacies]
                    ):
                        return PublishPlatformResult.failed(
                            "tiktok",
                            f"Privacy level '{privacy_level}' is not allowed for this TikTok creator.",
                        )

                    post_info = {
                        "title": caption,
                        "privacy_level": privacy_level,
                        "disable_comment": True
                        if creator_info.get("comment_disabled")
                        else bool(post_settings.get("disable_comment", True)),
                        "disable_duet": True
                        if creator_info.get("duet_disabled")
                        else bool(post_settings.get("disable_duet", True)),
                        "disable_stitch": True
                        if creator_info.get("stitch_disabled")
                        else bool(post_settings.get("disable_stitch", True)),
                        "brand_organic_toggle": bool(
                            post_settings.get("brand_organic_toggle", False)
                        ),
                        "brand_content_toggle": bool(
                            post_settings.get("brand_content_toggle", False)
                        ),
                    }

                cover_ms = clip.get("cover_timestamp_ms")
                if cover_ms is not None:
                    post_info["video_cover_timestamp_ms"] = max(0, int(cover_ms))
                init_body = {
                    "post_info": post_info,
                    "source_info": source_info,
                }

            init_resp = client.post(init_url, headers=headers, json=init_body)
            init_payload = _check_tiktok_envelope(init_resp, "init")
            init_data = init_payload.get("data") or {}
            publish_id = init_data.get("publish_id")
            if not publish_id:
                return PublishPlatformResult.failed("tiktok", "TikTok init response missing publish_id.")

            if upload_source == "FILE_UPLOAD":
                upload_url = init_data.get("upload_url")
                if not upload_url:
                    return PublishPlatformResult.failed(
                        "tiktok",
                        "TikTok FILE_UPLOAD init response missing upload_url.",
                    )
                assert video_path is not None
                _upload_chunks(
                    client,
                    upload_url=str(upload_url),
                    video_path=video_path,
                    file_size=int(source_info["video_size"]),
                    chunk_size=chunk_size,
                )

            deadline = clock_fn() + settings.tiktok_poll_timeout_sec
            while True:
                status_resp = client.post(
                    f"{TIKTOK_API_BASE}/post/publish/status/fetch/",
                    headers=headers,
                    json={"publish_id": publish_id},
                )
                status_payload = _check_tiktok_envelope(status_resp, "status fetch")
                status_data = status_payload.get("data") or {}
                status_val = str(status_data.get("status") or "").upper()
                if status_val in {"PUBLISH_COMPLETE", "SEND_TO_USER_INBOX"}:
                    return PublishPlatformResult.success(
                        "tiktok",
                        external_id=str(publish_id),
                        url=None,
                    )
                if status_val == "FAILED":
                    reason = status_data.get("fail_reason") or "TikTok publish failed."
                    return PublishPlatformResult.failed("tiktok", f"TikTok publish failed: {reason}")
                if clock_fn() >= deadline:
                    return PublishPlatformResult.failed(
                        "tiktok",
                        f"TikTok publish status polling timed out after {settings.tiktok_poll_timeout_sec}s.",
                    )
                sleep_fn(settings.tiktok_poll_interval_sec)
    except Exception as exc:  # noqa: BLE001
        return PublishPlatformResult.failed("tiktok", str(exc))
