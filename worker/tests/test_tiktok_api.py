from __future__ import annotations

import json
from pathlib import Path

import httpx

from worker.config import Settings
from worker.publishers.tiktok_api import publish_tiktok_video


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
        tiktok_access_token="tt-access-xyz",
        tiktok_post_mode="inbox",
        tiktok_privacy_level="SELF_ONLY",
        tiktok_upload_source="FILE_UPLOAD",
        tiktok_poll_interval_sec=1,
        tiktok_poll_timeout_sec=10,
    )
    return Settings(**{**base.__dict__, **overrides})


def test_publish_tiktok_inbox_file_upload_and_poll(tmp_path: Path) -> None:
    video_file = tmp_path / "clip.mp4"
    payload = b"0123456789abcdef"
    video_file.write_bytes(payload)

    uploaded_chunks: list[tuple[str, bytes]] = []
    poll_count = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/v2/post/publish/inbox/video/init/"):
            body = json.loads(request.content.decode("utf-8"))
            assert body["source_info"]["source"] == "FILE_UPLOAD"
            assert body["source_info"]["video_size"] == len(payload)
            assert body["source_info"]["total_chunk_count"] == 1
            return httpx.Response(
                200,
                json={
                    "data": {
                        "publish_id": "v_inbox_001",
                        "upload_url": "https://upload.tiktok.example/part1",
                    },
                    "error": {"code": "ok", "message": ""},
                },
            )
        if url == "https://upload.tiktok.example/part1" and request.method == "PUT":
            uploaded_chunks.append((request.headers["Content-Range"], request.content))
            return httpx.Response(201)
        if url.endswith("/v2/post/publish/status/fetch/"):
            poll_count["n"] += 1
            status = "PROCESSING_UPLOAD" if poll_count["n"] == 1 else "SEND_TO_USER_INBOX"
            return httpx.Response(
                200,
                json={"data": {"status": status}, "error": {"code": "ok"}},
            )
        return httpx.Response(404)

    ticks = iter([0.0, 1.0, 2.0])
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = publish_tiktok_video(
            {"tiktok_caption": "Coba tebak ini #fyp"},
            settings=_settings(),
            video_path=video_file,
            http_client=client,
            sleep_fn=lambda _: None,
            clock_fn=lambda: next(ticks, 2.0),
        )

    assert result.platform == "tiktok"
    assert result.status == "PUBLISHED"
    assert result.external_id == "v_inbox_001"
    assert uploaded_chunks == [(f"bytes 0-{len(payload) - 1}/{len(payload)}", payload)]


def test_publish_tiktok_direct_pull_from_url_and_failure() -> None:
    def direct_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/v2/post/publish/video/init/"):
            body = json.loads(request.content.decode("utf-8"))
            assert body["post_info"]["privacy_level"] == "PUBLIC_TO_EVERYONE"
            assert body["post_info"]["title"] == "Direct caption"
            assert body["source_info"] == {
                "source": "PULL_FROM_URL",
                "video_url": "https://cdn.example.com/clip.mp4",
            }
            return httpx.Response(
                200,
                json={"data": {"publish_id": "v_pub_002"}, "error": {"code": "ok"}},
            )
        if url.endswith("/v2/post/publish/status/fetch/"):
            return httpx.Response(
                200,
                json={
                    "data": {"status": "PUBLISH_COMPLETE", "publicaly_available_post_id": ["74123456"]},
                    "error": {"code": "ok"},
                },
            )
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(direct_handler)) as client:
        ok = publish_tiktok_video(
            {"tiktok_caption": "Direct caption", "video_url": "https://cdn.example.com/clip.mp4"},
            settings=_settings(
                tiktok_post_mode="direct",
                tiktok_privacy_level="PUBLIC_TO_EVERYONE",
                tiktok_upload_source="PULL_FROM_URL",
            ),
            http_client=client,
            sleep_fn=lambda _: None,
        )

    assert ok.status == "PUBLISHED"
    assert ok.external_id == "v_pub_002"

    def fail_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/init/"):
            return httpx.Response(
                200,
                json={"data": {}, "error": {"code": "access_token_invalid", "message": "Token expired"}},
            )
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(fail_handler)) as client:
        err = publish_tiktok_video(
            {"tiktok_caption": "Fail", "video_url": "https://cdn.example.com/clip.mp4"},
            settings=_settings(tiktok_upload_source="PULL_FROM_URL"),
            http_client=client,
        )
    assert err.status == "FAILED"
    assert "Token expired" in (err.error or "")


def test_publish_tiktok_video_direct_mode_includes_cover_timestamp_ms() -> None:
    captured_init: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/post/publish/video/init/"):
            captured_init.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"data": {"publish_id": "v_cov_001"}, "error": {"code": "ok"}})
        if request.url.path.endswith("/status/fetch/"):
            return httpx.Response(200, json={"data": {"status": "PUBLISH_COMPLETE"}, "error": {"code": "ok"}})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_tiktok_video(
            {"tiktok_caption": "Cover", "video_url": "https://cdn.example.com/clip.mp4", "cover_timestamp_ms": 950},
            settings=_settings(tiktok_post_mode="direct", tiktok_upload_source="PULL_FROM_URL"),
            http_client=client,
            sleep_fn=lambda _: None,
        )

    assert res.status == "PUBLISHED"
    assert captured_init[0]["post_info"]["video_cover_timestamp_ms"] == 950


def test_publish_tiktok_video_refreshes_access_token_when_oauth_configured() -> None:
    seen_auth_headers: list[str] = []
    seen_refresh_body: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/v2/oauth/token/"):
            seen_refresh_body.append(request.content.decode("utf-8"))
            return httpx.Response(200, json={"access_token": "fresh-tt-token"})
        if request.url.path.endswith("/post/publish/inbox/video/init/"):
            seen_auth_headers.append(request.headers.get("Authorization", ""))
            return httpx.Response(200, json={"data": {"publish_id": "v_ref_1"}, "error": {"code": "ok"}})
        if request.url.path.endswith("/status/fetch/"):
            seen_auth_headers.append(request.headers.get("Authorization", ""))
            return httpx.Response(200, json={"data": {"status": "PUBLISH_COMPLETE"}, "error": {"code": "ok"}})
        return httpx.Response(404)

    settings = _settings(
        tiktok_access_token=None,
        tiktok_client_key="ck-123",
        tiktok_client_secret="cs-456",
        tiktok_refresh_token="rt-789",
        tiktok_upload_source="PULL_FROM_URL",
    )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_tiktok_video(
            {"tiktok_caption": "Refreshed", "video_url": "https://cdn.example.com/clip.mp4"},
            settings=settings,
            http_client=client,
            sleep_fn=lambda _: None,
        )

    assert res.status == "PUBLISHED"
    assert len(seen_refresh_body) == 1
    assert "grant_type=refresh_token" in seen_refresh_body[0]
    assert "refresh_token=rt-789" in seen_refresh_body[0]
    assert seen_auth_headers == ["Bearer fresh-tt-token", "Bearer fresh-tt-token"]


def test_publish_tiktok_video_uses_token_loader_and_persists_rotated_refresh_token_even_on_init_403() -> None:
    seen_refresh_body: list[str] = []
    saved_bundles: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/v2/oauth/token/"):
            seen_refresh_body.append(request.content.decode("utf-8"))
            return httpx.Response(
                200,
                json={
                    "access_token": "fresh-tt-token",
                    "refresh_token": "rt-rotated-NEW",
                    "open_id": "oid-1",
                    "scope": "user.info.basic,video.upload",
                    "refresh_expires_in": 31536000,
                },
            )
        if request.url.path.endswith("/post/publish/inbox/video/init/"):
            return httpx.Response(
                403,
                json={"error": {"code": "unaudited_client", "message": "Forbidden"}},
            )
        return httpx.Response(404)

    settings = _settings(
        tiktok_access_token=None,
        tiktok_client_key="ck-123",
        tiktok_client_secret="cs-456",
        tiktok_refresh_token="rt-stale-env",
        tiktok_upload_source="PULL_FROM_URL",
    )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_tiktok_video(
            {"tiktok_caption": "Test", "video_url": "https://cdn.example.com/clip.mp4"},
            settings=settings,
            http_client=client,
            token_loader=lambda: "rt-latest-from-db",
            token_saver=lambda bundle: saved_bundles.append(bundle),
        )

    assert res.status == "FAILED"
    assert len(seen_refresh_body) == 1
    assert "refresh_token=rt-latest-from-db" in seen_refresh_body[0]
    assert len(saved_bundles) == 1
    assert saved_bundles[0]["refresh_token"] == "rt-rotated-NEW"
    assert saved_bundles[0]["open_id"] == "oid-1"


def test_publish_tiktok_direct_sends_user_consented_post_settings_and_checks_creator_info() -> None:
    captured_init: list[dict] = []
    called_creator_info = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/post/publish/creator_info/query/"):
            called_creator_info["n"] += 1
            return httpx.Response(
                200,
                json={
                    "data": {
                        "creator_nickname": "Bima Studio",
                        "privacy_level_options": ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
                        "comment_disabled": False,
                        "duet_disabled": True,
                        "stitch_disabled": False,
                        "max_video_post_duration_sec": 180,
                    },
                    "error": {"code": "ok", "message": ""},
                },
            )
        if request.url.path.endswith("/post/publish/video/init/"):
            captured_init.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"data": {"publish_id": "v_dir_settings"}, "error": {"code": "ok"}})
        if request.url.path.endswith("/status/fetch/"):
            return httpx.Response(200, json={"data": {"status": "PUBLISH_COMPLETE"}, "error": {"code": "ok"}})
        return httpx.Response(404)

    clip = {
        "tiktok_caption": "Compliant direct post #fyp",
        "video_url": "https://auto-clip-lake.vercel.app/api/tiktok/media/c1?exp=9&sig=x",
        "start_time": 10.0,
        "end_time": 45.0,
        "tiktok_post_settings": {
            "privacy_level": "PUBLIC_TO_EVERYONE",
            "disable_comment": False,
            "disable_duet": False,  # creator duet_disabled=True => must force True
            "disable_stitch": True,
            "brand_organic_toggle": True,
            "brand_content_toggle": False,
        },
    }

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_tiktok_video(
            clip,
            settings=_settings(tiktok_post_mode="direct", tiktok_upload_source="PULL_FROM_URL"),
            http_client=client,
            sleep_fn=lambda _: None,
        )

    assert res.status == "PUBLISHED"
    assert called_creator_info["n"] == 1
    post_info = captured_init[0]["post_info"]
    assert post_info["privacy_level"] == "PUBLIC_TO_EVERYONE"
    assert post_info["disable_comment"] is False
    assert post_info["disable_duet"] is True
    assert post_info["disable_stitch"] is True
    assert post_info["brand_organic_toggle"] is True
    assert post_info["brand_content_toggle"] is False


def test_publish_tiktok_direct_rejects_branded_private_and_exceeded_duration() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/post/publish/creator_info/query/"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "creator_nickname": "Bima Studio",
                        "privacy_level_options": ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
                        "max_video_post_duration_sec": 30,
                    },
                    "error": {"code": "ok", "message": ""},
                },
            )
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        # Point 3b: Branded Content + SELF_ONLY blocked before upload
        branded_private = publish_tiktok_video(
            {
                "tiktok_caption": "Sponsored",
                "video_url": "https://cdn.example.com/clip.mp4",
                "start_time": 0.0,
                "end_time": 20.0,
                "tiktok_post_settings": {
                    "privacy_level": "SELF_ONLY",
                    "brand_content_toggle": True,
                },
            },
            settings=_settings(tiktok_post_mode="direct", tiktok_upload_source="PULL_FROM_URL"),
            http_client=client,
        )
        assert branded_private.status == "FAILED"
        assert "private" in (branded_private.error or "").lower()

        # Point 1c: Duration exceeds max_video_post_duration_sec (30s)
        too_long = publish_tiktok_video(
            {
                "tiktok_caption": "Too long",
                "video_url": "https://cdn.example.com/clip.mp4",
                "start_time": 0.0,
                "end_time": 45.0,
                "tiktok_post_settings": {
                    "privacy_level": "PUBLIC_TO_EVERYONE",
                },
            },
            settings=_settings(tiktok_post_mode="direct", tiktok_upload_source="PULL_FROM_URL"),
            http_client=client,
        )
        assert too_long.status == "FAILED"
        assert "30" in (too_long.error or "")

