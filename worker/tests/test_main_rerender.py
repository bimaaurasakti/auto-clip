from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from worker.config import Settings
from worker.main_rerender import run_rerender_clip


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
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
        supabase_service_role_key="service-role",
        r2_account_id="acc123",
        r2_access_key_id="key",
        r2_secret_access_key="secret",
        r2_bucket_name="autoclip",
        r2_public_url="https://pub-demo.r2.dev",
    )


def test_run_rerender_clip_downloads_renders_uploads_updates_and_cleans_old_r2(tmp_path: Path) -> None:
    settings = _make_settings(tmp_path)
    clip_id = "clip-uuid-1"
    queue_id = "queue-uuid-1"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 18.0,
        "end_time": 52.0,
        "r2_object_key": "clips/abc123/clip_1.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123/clip_1.mp4",
        "hook_text": "Momen penting!",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {
        "id": clip_id,
        "r2_object_key": "clips/abc123def45/retrim_clip-uui.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123def45/retrim_clip-uui.mp4",
    }

    storage = MagicMock()
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/retrim_clip-uui.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/retrim_clip-uui.mp4",
    )

    def fake_download(url, start_sec, end_sec, work_dir, cookies_path=None):
        work_dir.mkdir(parents=True, exist_ok=True)
        seg = work_dir / "seg.mp4"
        seg.write_bytes(b"raw")
        return seg, 13.0, 57.0

    captured_cut: dict[str, object] = {}

    def fake_cut(src, out, **kwargs):
        captured_cut.update(kwargs)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"rendered")
        return out

    result = run_rerender_clip(
        clip_id,
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=fake_download,
        cut_fn=fake_cut,
        subtitle_fn=lambda *a, **kw: None,
    )

    assert result["status"] == "RERENDERED"
    assert result["clip_id"] == clip_id
    assert captured_cut["clip_start_sec"] == 18.0
    assert captured_cut["clip_end_sec"] == 52.0
    assert captured_cut["hook_text"] == "Momen penting!"
    storage.upload_mp4.assert_called_once()
    repo.update_clip.assert_called_once()
    storage.delete_object.assert_called_once_with("clips/abc123/clip_1.mp4")


def test_run_rerender_clip_raises_when_clip_not_found(tmp_path: Path) -> None:
    settings = _make_settings(tmp_path)
    repo = MagicMock()
    repo.get_clip.return_value = None

    with pytest.raises(ValueError, match="not found"):
        run_rerender_clip("missing-id", settings=settings, repo=repo, storage=MagicMock())
