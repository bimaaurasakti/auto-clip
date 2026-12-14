from __future__ import annotations

from pathlib import Path

import httpx

from worker.config import Settings
from worker.publishers.instagram_reels import publish_instagram_reel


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
        ig_user_id="17841400001",
        ig_access_token="ig-token-abc",
        ig_graph_base_url="https://graph.facebook.com/v21.0",
        ig_poll_interval_sec=1,
        ig_poll_timeout_sec=10,
    )
    return Settings(**{**base.__dict__, **overrides})


def test_publish_instagram_reel_creates_polls_and_publishes() -> None:
    poll_calls = {"count": 0}
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if request.method == "POST" and url.endswith("/17841400001/media"):
            body = request.content.decode("utf-8")
            assert "media_type=REELS" in body
            assert "https%3A%2F%2Fcdn.example.com%2Fclip.mp4" in body
            return httpx.Response(200, json={"id": "creation_111"})
        if request.method == "GET" and "/creation_111" in url:
            poll_calls["count"] += 1
            status_code = "IN_PROGRESS" if poll_calls["count"] == 1 else "FINISHED"
            return httpx.Response(200, json={"id": "creation_111", "status_code": status_code})
        if request.method == "POST" and url.endswith("/17841400001/media_publish"):
            return httpx.Response(200, json={"id": "ig_media_777"})
        if request.method == "GET" and "/ig_media_777" in url:
            return httpx.Response(200, json={"id": "ig_media_777", "permalink": "https://www.instagram.com/reel/ABC123/"})
        return httpx.Response(404)

    ticks = iter([0.0, 1.0, 2.0, 3.0])

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = publish_instagram_reel(
            {"video_url": "https://cdn.example.com/clip.mp4", "ig_caption": "Simpan reel ini!"},
            settings=_settings(),
            http_client=client,
            sleep_fn=sleeps.append,
            clock_fn=lambda: next(ticks, 3.0),
        )

    assert result.platform == "instagram"
    assert result.status == "PUBLISHED"
    assert result.external_id == "ig_media_777"
    assert result.url == "https://www.instagram.com/reel/ABC123/"
    assert sleeps == [1]


def test_publish_instagram_reel_fails_on_container_error_and_timeout() -> None:
    def err_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(200, json={"id": "creation_err"})
        return httpx.Response(200, json={"status_code": "ERROR", "status": "Invalid video aspect ratio"})

    with httpx.Client(transport=httpx.MockTransport(err_handler)) as client:
        failed = publish_instagram_reel(
            {"video_url": "https://cdn.example.com/clip.mp4", "ig_caption": "Caption"},
            settings=_settings(),
            http_client=client,
            sleep_fn=lambda _: None,
        )
    assert failed.status == "FAILED"
    assert "ERROR" in (failed.error or "")

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(200, json={"id": "creation_slow"})
        return httpx.Response(200, json={"status_code": "IN_PROGRESS"})

    clock_values = iter([0.0, 5.0, 15.0])
    with httpx.Client(transport=httpx.MockTransport(timeout_handler)) as client:
        timed_out = publish_instagram_reel(
            {"video_url": "https://cdn.example.com/clip.mp4"},
            settings=_settings(ig_poll_timeout_sec=10),
            http_client=client,
            sleep_fn=lambda _: None,
            clock_fn=lambda: next(clock_values, 15.0),
        )
    assert timed_out.status == "FAILED"
    assert "timed out" in (timed_out.error or "").lower()


def test_publish_instagram_reel_includes_thumb_offset_when_cover_timestamp_present() -> None:
    captured_form: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/media"):
            captured_form.append(request.content.decode("utf-8"))
            return httpx.Response(200, json={"id": "creation_cov"})
        if request.url.path.endswith("/creation_cov"):
            return httpx.Response(200, json={"status_code": "FINISHED"})
        if request.url.path.endswith("/media_publish"):
            return httpx.Response(200, json={"id": "media_cov"})
        if request.url.path.endswith("/media_cov"):
            return httpx.Response(200, json={"permalink": "https://www.instagram.com/reel/cov/"})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = publish_instagram_reel(
            {"video_url": "https://cdn.example.com/clip.mp4", "ig_caption": "Cap", "cover_timestamp_ms": 1100},
            settings=_settings(),
            http_client=client,
            sleep_fn=lambda _: None,
        )

    assert res.status == "PUBLISHED"
    assert "thumb_offset=1100" in captured_form[0]
