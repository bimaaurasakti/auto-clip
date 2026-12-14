from __future__ import annotations

import json
from pathlib import Path

import httpx

from worker.config import Settings
from worker.publishers.youtube_shorts import publish_youtube_short


def _settings(**overrides) -> Settings:
    base = Settings(
        gemini_api_key=None,
        model_stage1="gemini-3.5-flash-lite",
        model_stage2="gemini-3.8-flash",
        model_stage3="gemini-4-hydrogen",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=Path("./tmp_media"),
        output_dir=Path("./output_clips"),
        yt_client_id="yt-client-id",
        yt_client_secret="yt-client-secret",
        yt_refresh_token="yt-refresh-token",
        yt_privacy_status="private",
    )
    return Settings(**{**base.__dict__, **overrides})


def test_publish_youtube_short_refreshes_token_and_uploads_resumable(tmp_path: Path) -> None:
    video_file = tmp_path / "clip.mp4"
    video_bytes = b"fake-mp4-binary-payload"
    video_file.write_bytes(video_bytes)

    seen_requests: list[tuple[str, str, dict, bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append((request.method, str(request.url), dict(request.headers), request.content))
        if str(request.url) == "https://oauth2.googleapis.com/token":
            return httpx.Response(200, json={"access_token": "yt-access-123", "expires_in": 3600})
        if "upload/youtube/v3/videos" in str(request.url) and request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            assert "#Shorts" in body["snippet"]["title"]
            assert len(body["snippet"]["title"]) <= 100
            assert body["status"]["privacyStatus"] == "private"
            return httpx.Response(
                200,
                headers={"Location": "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=up-1"},
            )
        if "upload_id=up-1" in str(request.url) and request.method == "PUT":
            assert request.content == video_bytes
            return httpx.Response(200, json={"id": "ytVid999"})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = publish_youtube_short(
            {
                "yt_title": "Hook Keren Banget",
                "yt_description": "Deskripsi video pendek",
                "scheduled_at": None,
            },
            video_path=video_file,
            settings=_settings(),
            http_client=client,
        )

    assert result.platform == "youtube"
    assert result.status == "PUBLISHED"
    assert result.external_id == "ytVid999"
    assert result.url == "https://youtube.com/shorts/ytVid999"
    assert result.error is None
    assert len(seen_requests) == 3


def test_publish_youtube_short_forces_private_when_scheduled_at_set(tmp_path: Path) -> None:
    video_file = tmp_path / "clip.mp4"
    video_file.write_bytes(b"mp4")
    captured_metadata: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://oauth2.googleapis.com/token":
            return httpx.Response(200, json={"access_token": "yt-access-123"})
        if request.method == "POST":
            captured_metadata.update(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, headers={"Location": "https://upload.example/1"})
        if request.method == "PUT":
            return httpx.Response(200, json={"id": "sched123"})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = publish_youtube_short(
            {
                "yt_title": "Scheduled Clip #Shorts",
                "yt_description": "Desc",
                "scheduled_at": "2026-12-15T12:00:00Z",
            },
            video_path=video_file,
            settings=_settings(yt_privacy_status="public"),
            http_client=client,
        )

    assert result.status == "PUBLISHED"
    assert captured_metadata["status"]["publishAt"] == "2026-12-15T12:00:00Z"
    assert captured_metadata["status"]["privacyStatus"] == "private"


def test_publish_youtube_short_returns_failed_on_missing_config_or_api_error(tmp_path: Path) -> None:
    video_file = tmp_path / "clip.mp4"
    video_file.write_bytes(b"mp4")

    missing_cfg = publish_youtube_short(
        {"yt_title": "Test"},
        video_path=video_file,
        settings=_settings(yt_refresh_token=None),
    )
    assert missing_cfg.status == "FAILED"
    assert "YT_REFRESH_TOKEN" in (missing_cfg.error or "")

    def error_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "invalid_grant", "error_description": "Token revoked"})

    with httpx.Client(transport=httpx.MockTransport(error_handler)) as client:
        failed = publish_youtube_short(
            {"yt_title": "Test"},
            video_path=video_file,
            settings=_settings(),
            http_client=client,
        )

    assert failed.status == "FAILED"
    assert failed.external_id is None
    assert "Token revoked" in (failed.error or "")


def test_publish_youtube_short_sets_thumbnail_best_effort_without_failing_on_403(tmp_path: Path) -> None:
    video_file = tmp_path / "clip.mp4"
    video_file.write_bytes(b"mp4-bytes")
    thumb_file = tmp_path / "thumb.jpg"
    thumb_file.write_bytes(b"\xff\xd8\xff\xe0")
    thumb_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if "oauth2.googleapis.com/token" in str(request.url):
            return httpx.Response(200, json={"access_token": "yt-token"})
        if "uploadType=resumable" in str(request.url):
            return httpx.Response(200, headers={"Location": "https://upload.example.com/yt/1"})
        if "upload.example.com/yt/1" in str(request.url):
            return httpx.Response(200, json={"id": "yt_vid_123"})
        if "thumbnails/set" in str(request.url):
            thumb_requests.append(request)
            return httpx.Response(403, json={"error": {"message": "Unverified channel"}})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_youtube_short(
            {"yt_title": "Test Thumb"},
            video_path=video_file,
            thumbnail_path=thumb_file,
            settings=_settings(),
            http_client=client,
        )

    assert res.status == "PUBLISHED"
    assert res.external_id == "yt_vid_123"
    assert len(thumb_requests) == 1
    assert thumb_requests[0].url.params["videoId"] == "yt_vid_123"
    assert thumb_requests[0].headers["Content-Type"] == "image/jpeg"
