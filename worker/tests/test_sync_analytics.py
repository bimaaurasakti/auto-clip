from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest

from worker.config import Settings
from worker.sync_analytics import (
    fetch_instagram_statistics,
    fetch_tiktok_statistics,
    fetch_youtube_statistics,
    main,
    run_sync_analytics,
)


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
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="srv",
        r2_account_id="acc",
        r2_access_key_id="ak",
        r2_secret_access_key="sk",
        r2_bucket_name="bkt",
        r2_public_url="https://cdn.example.com",
        yt_client_id="yt-cid",
        yt_client_secret="yt-sec",
        yt_refresh_token="yt-ref",
        ig_user_id="ig-uid",
        ig_access_token="ig-tok",
        tiktok_access_token="tt-tok",
    )
    return Settings(**{**base.__dict__, **overrides})


class _FakeAnalyticsRepo:
    def __init__(self, clips: list[dict[str, Any]]) -> None:
        self.clips = [dict(c) for c in clips]
        self.updated: list[tuple[str, dict[str, Any]]] = []

    def list_published_clips_for_analytics(self, *, limit: int = 100) -> list[dict[str, Any]]:
        return [dict(c) for c in self.clips[:limit]]

    def update_clip_analytics(
        self,
        clip_id: str,
        *,
        views_count: int,
        likes_count: int,
        comments_count: int,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        payload = {
            "views_count": views_count,
            "likes_count": likes_count,
            "comments_count": comments_count,
            "last_synced_at": (now or datetime.now(timezone.utc)).isoformat(),
        }
        self.updated.append((clip_id, payload))
        return {"id": clip_id, **payload}


def test_fetch_platform_statistics_and_run_sync_analytics() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://oauth2.googleapis.com/token":
            return httpx.Response(200, json={"access_token": "yt-access"})
        if "googleapis.com/youtube/v3/videos" in url:
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "yt-1",
                            "statistics": {"viewCount": "1200", "likeCount": "85", "commentCount": "9"},
                        }
                    ]
                },
            )
        if "graph.facebook.com/v21.0/ig-1/insights" in url:
            return httpx.Response(200, json={"data": [{"values": [{"value": 800}]}]})
        if "graph.facebook.com/v21.0/ig-1" in url:
            return httpx.Response(200, json={"like_count": 40, "comments_count": 6})
        if "open.tiktokapis.com/v2/video/query/" in url:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "videos": [
                            {"id": "tt-1", "view_count": 3000, "like_count": 210, "comment_count": 15}
                        ]
                    }
                },
            )
        return httpx.Response(404)

    settings = _settings()
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        yt = fetch_youtube_statistics(["yt-1"], settings=settings, http_client=client)
        ig = fetch_instagram_statistics(["ig-1"], settings=settings, http_client=client)
        tt = fetch_tiktok_statistics(["tt-1"], settings=settings, http_client=client)
        assert yt == {"yt-1": {"views": 1200, "likes": 85, "comments": 9}}
        assert ig == {"ig-1": {"views": 800, "likes": 40, "comments": 6}}
        assert tt == {"tt-1": {"views": 3000, "likes": 210, "comments": 15}}

        repo = _FakeAnalyticsRepo(
            [
                {
                    "id": "clip-1",
                    "validation_status": "PUBLISHED",
                    "publish_results": {
                        "youtube": {"status": "PUBLISHED", "external_id": "yt-1"},
                        "instagram": {"status": "PUBLISHED", "external_id": "ig-1"},
                        "tiktok": {"status": "PUBLISHED", "external_id": "tt-1"},
                    },
                }
            ]
        )
        summary = run_sync_analytics(
            settings=settings,
            repo=repo,
            http_client=client,
            now=datetime(2026, 12, 11, 14, 0, tzinfo=timezone.utc),
        )

    assert summary["status"] == "COMPLETED"
    assert summary["clips_scanned"] == 1
    assert summary["clips_updated"] == 1
    assert summary["errors"] == []
    assert repo.updated[0][0] == "clip-1"
    assert repo.updated[0][1]["views_count"] == 5000
    assert repo.updated[0][1]["likes_count"] == 335
    assert repo.updated[0][1]["comments_count"] == 30


def test_run_sync_analytics_isolates_platform_error_and_handles_idle() -> None:
    idle_repo = _FakeAnalyticsRepo([])
    idle_res = run_sync_analytics(settings=_settings(), repo=idle_repo)
    assert idle_res["status"] == "IDLE"
    assert idle_res["clips_updated"] == 0

    def partial_error_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://oauth2.googleapis.com/token":
            return httpx.Response(401, json={"error": "invalid_grant"})
        if "open.tiktokapis.com/v2/video/query/" in url:
            return httpx.Response(
                200,
                json={"data": {"videos": [{"id": "tt-1", "view_count": 900, "like_count": 50, "comment_count": 4}]}},
            )
        return httpx.Response(404)

    repo = _FakeAnalyticsRepo(
        [
            {
                "id": "clip-partial",
                "validation_status": "PUBLISHED",
                "publish_results": {
                    "youtube": {"status": "PUBLISHED", "external_id": "yt-bad"},
                    "tiktok": {"status": "PUBLISHED", "external_id": "tt-1"},
                },
            }
        ]
    )
    with httpx.Client(transport=httpx.MockTransport(partial_error_handler)) as client:
        res = run_sync_analytics(settings=_settings(), repo=repo, http_client=client)

    assert res["status"] == "COMPLETED"
    assert res["clips_updated"] == 1
    assert len(res["errors"]) == 1
    assert "youtube:" in res["errors"][0]
    assert repo.updated[0][1]["views_count"] == 900


def test_sync_analytics_cli_main(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    settings = _settings()
    monkeypatch.setattr("worker.sync_analytics.load_settings", lambda **kwargs: settings)
    monkeypatch.setattr(
        "worker.sync_analytics.run_sync_analytics",
        lambda *, settings, limit: {"status": "IDLE", "limit": limit},
    )

    rc = main(["--limit", "25"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["limit"] == 25
