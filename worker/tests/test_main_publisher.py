from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from worker.config import Settings
from worker.main_publisher import main, run_due_scheduled_publishers, run_publisher
from worker.publishers.models import PublishPlatformResult


class FakeRepo:
    def __init__(self, clip: dict[str, Any] | None = None, *, clips: list[dict[str, Any]] | None = None) -> None:
        self.clips: dict[str, dict[str, Any]] = {}
        if clip is not None:
            self.clips[str(clip["id"])] = dict(clip)
        if clips:
            for item in clips:
                self.clips[str(item["id"])] = dict(item)
        self.updates: list[tuple[str, dict[str, Any]]] = []

    @property
    def clip(self) -> dict[str, Any] | None:
        if len(self.clips) == 1:
            return next(iter(self.clips.values()))
        return None

    def get_clip(self, clip_id: str) -> dict[str, Any] | None:
        found = self.clips.get(clip_id)
        return dict(found) if found is not None else None

    def update_clip(self, clip_id: str, updates: dict[str, Any]) -> dict[str, Any]:
        assert clip_id in self.clips
        self.updates.append((clip_id, dict(updates)))
        self.clips[clip_id].update(updates)
        return dict(self.clips[clip_id])

    def list_due_scheduled_clips(self, *, now: datetime | None = None, limit: int = 50) -> list[dict[str, Any]]:
        current_iso = (now or datetime.now(timezone.utc)).isoformat()
        due = [
            dict(row)
            for row in self.clips.values()
            if row.get("validation_status") in {"PUBLISHING", "PARTIAL_FAILED"}
            and row.get("scheduled_at") is not None
            and str(row["scheduled_at"]) <= current_iso
        ]
        due.sort(key=lambda r: str(r["scheduled_at"]))
        return due[:limit]


class FakeStorage:
    def __init__(self, *, fail_delete: bool = False) -> None:
        self.downloaded: list[tuple[str, Path]] = []
        self.deleted: list[str] = []
        self.fail_delete = fail_delete

    def download_mp4(self, object_key: str, dest_path: Path) -> Path:
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        dest_path.write_bytes(b"mp4-content")
        self.downloaded.append((object_key, dest_path))
        return dest_path

    def delete_object(self, object_key: str) -> None:
        if self.fail_delete:
            raise RuntimeError("R2 delete failed")
        self.deleted.append(object_key)


def _settings(tmp_path: Path, **overrides) -> Settings:
    base = Settings(
        gemini_api_key=None,
        model_stage1="gemini-3.5-flash-lite",
        model_stage2="gemini-3.8-flash",
        model_stage3="gemini-4-hydrogen",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=tmp_path / "work",
        output_dir=tmp_path / "out",
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="srv-key",
        r2_account_id="acc",
        r2_access_key_id="ak",
        r2_secret_access_key="sk",
        r2_bucket_name="bucket",
        r2_public_url="https://cdn.example.com",
    )
    return Settings(**{**base.__dict__, **overrides})


def _clip_row(**overrides) -> dict[str, Any]:
    base = {
        "id": "clip-uuid-1",
        "queue_id": "queue-uuid-1",
        "r2_object_key": "clips/vid1/clip_1.mp4",
        "video_url": "https://cdn.example.com/clips/vid1/clip_1.mp4",
        "yt_title": "YT Title",
        "yt_description": "YT Desc",
        "tiktok_caption": "TT Caption",
        "ig_caption": "IG Caption",
        "validation_status": "PENDING_REVIEW",
        "target_platforms": ["youtube", "tiktok", "instagram"],
        "publish_results": {},
        "scheduled_at": None,
        "validated_at": None,
    }
    return {**base, **overrides}


def test_run_publisher_all_success_deletes_r2_and_cleans_local_file(tmp_path: Path) -> None:
    repo = FakeRepo(_clip_row())
    storage = FakeStorage()
    settings = _settings(tmp_path)

    result = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        youtube_fn=lambda clip, *, video_path, settings: PublishPlatformResult.success(
            "youtube", external_id="yt1", url="https://youtube.com/shorts/yt1"
        ),
        tiktok_fn=lambda clip, *, video_path, settings: PublishPlatformResult.success(
            "tiktok", external_id="tt1"
        ),
        instagram_fn=lambda clip, *, settings: PublishPlatformResult.success(
            "instagram", external_id="ig1", url="https://instagram.com/reel/ig1/"
        ),
    )

    assert result["status"] == "PUBLISHED"
    assert result["r2_deleted"] is True
    assert storage.deleted == ["clips/vid1/clip_1.mp4"]
    assert len(storage.downloaded) == 1
    assert not (settings.work_dir / "publish_clip-uuid-1").exists()
    assert repo.clip is not None
    assert repo.clip["validation_status"] == "PUBLISHED"
    assert repo.clip["publish_results"]["youtube"]["status"] == "PUBLISHED"
    assert repo.clip["publish_results"]["tiktok"]["status"] == "PUBLISHED"
    assert repo.clip["publish_results"]["instagram"]["status"] == "PUBLISHED"


def test_run_publisher_partial_failure_retains_r2_and_retries_only_failed(tmp_path: Path) -> None:
    repo = FakeRepo(_clip_row())
    storage = FakeStorage()
    settings = _settings(tmp_path)

    first = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        youtube_fn=lambda clip, *, video_path, settings: PublishPlatformResult.success(
            "youtube", external_id="yt1"
        ),
        tiktok_fn=lambda clip, *, video_path, settings: PublishPlatformResult.failed(
            "tiktok", "TikTok token expired"
        ),
        instagram_fn=lambda clip, *, settings: PublishPlatformResult.success(
            "instagram", external_id="ig1"
        ),
    )

    assert first["status"] == "PARTIAL_FAILED"
    assert first["r2_deleted"] is False
    assert storage.deleted == []
    assert repo.clip["validation_status"] == "PARTIAL_FAILED"

    called_platforms: list[str] = []

    def fail_if_called_yt(*args, **kwargs):
        called_platforms.append("youtube")
        return PublishPlatformResult.success("youtube", external_id="yt2")

    def fail_if_called_ig(*args, **kwargs):
        called_platforms.append("instagram")
        return PublishPlatformResult.success("instagram", external_id="ig2")

    def succeed_tt(*args, **kwargs):
        called_platforms.append("tiktok")
        return PublishPlatformResult.success("tiktok", external_id="tt-retry")

    second = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        youtube_fn=fail_if_called_yt,
        tiktok_fn=succeed_tt,
        instagram_fn=fail_if_called_ig,
    )

    assert called_platforms == ["tiktok"]
    assert second["status"] == "PUBLISHED"
    assert second["r2_deleted"] is True
    assert storage.deleted == ["clips/vid1/clip_1.mp4"]
    assert repo.clip["publish_results"]["youtube"]["external_id"] == "yt1"
    assert repo.clip["publish_results"]["tiktok"]["external_id"] == "tt-retry"


def test_run_publisher_skips_r2_download_when_only_instagram_pending_and_blocks_rejected(tmp_path: Path) -> None:
    repo = FakeRepo(_clip_row(target_platforms=["instagram"]))
    storage = FakeStorage()
    settings = _settings(tmp_path)

    res = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        instagram_fn=lambda clip, *, settings: PublishPlatformResult.success("instagram", external_id="ig1"),
    )
    assert res["status"] == "PUBLISHED"
    assert storage.downloaded == []
    assert storage.deleted == ["clips/vid1/clip_1.mp4"]

    rejected_repo = FakeRepo(_clip_row(validation_status="REJECTED"))
    with pytest.raises(ValueError, match="REJECTED"):
        run_publisher("clip-uuid-1", settings=settings, repo=rejected_repo, storage=storage)


def test_main_cli_routes_clip_id_and_exit_codes(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings = _settings(tmp_path)
    monkeypatch.setattr("worker.main_publisher.load_settings", lambda **kwargs: settings)
    monkeypatch.setattr(
        "worker.main_publisher.run_publisher",
        lambda clip_id, *, settings: {"status": "PUBLISHED", "clip_id": clip_id},
    )

    rc = main(["--clip-id", "clip-123"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["clip_id"] == "clip-123"

    monkeypatch.setattr(
        "worker.main_publisher.run_publisher",
        lambda clip_id, *, settings: {"status": "PARTIAL_FAILED", "clip_id": clip_id},
    )
    assert main(["--clip-id", "clip-123"]) == 1

    monkeypatch.setattr(
        "worker.main_publisher.run_due_scheduled_publishers",
        lambda *, settings: {"status": "IDLE", "due_count": 0},
    )
    assert main(["--process-due"]) == 0


def test_run_publisher_smart_schedule_future_and_due_lifecycle(tmp_path: Path) -> None:
    now_before = datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc)
    future_iso = "2026-12-11T11:00:00Z"
    repo = FakeRepo(_clip_row(scheduled_at=future_iso))
    storage = FakeStorage()
    settings = _settings(tmp_path)

    seen_yt_sched: list[str | None] = []
    called_platforms: list[str] = []

    def fake_yt(clip, *, video_path, settings):
        called_platforms.append("youtube")
        seen_yt_sched.append(clip.get("scheduled_at"))
        return PublishPlatformResult.success("youtube", external_id="yt-sched")

    def fake_tt(clip, *, video_path, settings):
        called_platforms.append("tiktok")
        return PublishPlatformResult.success("tiktok", external_id="tt-due")

    def fake_ig(clip, *, settings):
        called_platforms.append("instagram")
        return PublishPlatformResult.success("instagram", external_id="ig-due")

    first = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        now=now_before,
        youtube_fn=fake_yt,
        tiktok_fn=fake_tt,
        instagram_fn=fake_ig,
    )
    assert first["status"] == "SCHEDULED"
    assert first["r2_deleted"] is False
    assert storage.deleted == []
    assert called_platforms == ["youtube"]
    assert seen_yt_sched == [future_iso]
    assert repo.clip is not None
    assert repo.clip["validation_status"] == "PUBLISHING"
    assert repo.clip["publish_results"]["youtube"]["status"] == "PUBLISHED"
    assert repo.clip["publish_results"]["tiktok"]["status"] == "SCHEDULED"
    assert repo.clip["publish_results"]["instagram"]["status"] == "SCHEDULED"

    # Now time reaches scheduled_at -> process-due runs remaining deferred platforms and cleans up R2
    now_due = datetime(2026, 12, 11, 11, 5, tzinfo=timezone.utc)
    called_platforms.clear()
    due_res = run_due_scheduled_publishers(
        settings=settings,
        repo=repo,
        storage=storage,
        now=now_due,
        youtube_fn=fake_yt,
        tiktok_fn=fake_tt,
        instagram_fn=fake_ig,
    )
    assert due_res["status"] == "COMPLETED"
    assert due_res["due_count"] == 1
    assert set(called_platforms) == {"tiktok", "instagram"}
    assert repo.clip["validation_status"] == "PUBLISHED"
    assert storage.deleted == ["clips/vid1/clip_1.mp4"]


def test_run_publisher_future_youtube_only_deletes_r2_immediately(tmp_path: Path) -> None:
    now_before = datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc)
    repo = FakeRepo(_clip_row(target_platforms=["youtube"], scheduled_at="2026-12-11T11:00:00Z"))
    storage = FakeStorage()
    settings = _settings(tmp_path)

    res = run_publisher(
        "clip-uuid-1",
        settings=settings,
        repo=repo,
        storage=storage,
        now=now_before,
        youtube_fn=lambda clip, *, video_path, settings: PublishPlatformResult.success("youtube", external_id="yt1"),
    )
    assert res["status"] == "PUBLISHED"
    assert res["r2_deleted"] is True
    assert storage.deleted == ["clips/vid1/clip_1.mp4"]
