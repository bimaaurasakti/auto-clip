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


def test_run_rerender_clip_subtitle_only_fast_path_uses_clean_clip(tmp_path: Path) -> None:
    settings = _make_settings(tmp_path)
    clip_id = "clip-uuid-fast"
    queue_id = "queue-uuid-fast"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 30.0,
        "r2_object_key": "clips/abc123def45/clip_1.mp4",
        "clean_r2_object_key": "clips/abc123def45/clip_1_clean.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123def45/clip_1.mp4",
        "subtitle_segments": [
            {
                "start": 0.2,
                "end": 1.1,
                "words": [{"word": "Edited", "start": 0.2, "end": 1.1}],
            }
        ],
        "hook_text": "Hook",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {
        "id": clip_id,
        "r2_object_key": "clips/abc123def45/sub_clip-uui.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123def45/sub_clip-uui.mp4",
    }

    storage = MagicMock()
    storage.download_mp4.side_effect = lambda key, dest: (
        dest.parent.mkdir(parents=True, exist_ok=True),
        dest.write_bytes(b"clean-mp4"),
        dest,
    )[-1]
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/sub_clip-uui.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/sub_clip-uui.mp4",
    )

    download_mock = MagicMock()
    face_track_mock = MagicMock()
    captured_ass: list[str] = []

    def fake_burn(clean_p: Path, out_p: Path, ass_p: Path) -> Path:
        captured_ass.append(ass_p.read_text(encoding="utf-8"))
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(b"burned-mp4")
        return out_p

    burn_mock = MagicMock(side_effect=fake_burn)

    result = run_rerender_clip(
        clip_id,
        mode="subtitle_only",
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=download_mock,
        face_track_fn=face_track_mock,
        burn_fn=burn_mock,
    )

    assert result["status"] == "RERENDERED"
    assert result["mode"] == "subtitle_only"
    download_mock.assert_not_called()
    face_track_mock.assert_not_called()
    storage.download_mp4.assert_called_once()
    assert storage.download_mp4.call_args[0][0] == "clips/abc123def45/clip_1_clean.mp4"
    burn_mock.assert_called_once()
    assert captured_ass and "EDITED" in captured_ass[0]
    storage.delete_object.assert_called_once_with("clips/abc123def45/clip_1.mp4")


def test_run_rerender_clip_materializes_youtube_cookies_txt_and_cleans_up(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("YOUTUBE_COOKIES_TXT", "# Netscape HTTP Cookie File\r\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc\r\n")
    settings = _make_settings(tmp_path)
    clip_id = "clip-cookie-1"
    queue_id = "queue-cookie-1"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 25.0,
        "r2_object_key": "clips/vid/clip_1.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/vid/clip_1.mp4",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {"id": clip_id}

    storage = MagicMock()
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/retrim_clip-coo.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/retrim_clip-coo.mp4",
    )

    seen_cookie_contents: list[str] = []
    seen_cookie_paths: list[Path] = []

    def fake_download(url, start_sec, end_sec, work_dir, cookies_path=None):
        assert cookies_path is not None
        seen_cookie_paths.append(cookies_path)
        seen_cookie_contents.append(cookies_path.read_text(encoding="utf-8"))
        work_dir.mkdir(parents=True, exist_ok=True)
        seg = work_dir / "seg.mp4"
        seg.write_bytes(b"raw")
        return seg, 5.0, 30.0

    def fake_cut(src, out, **kwargs):
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"rendered")
        return out

    run_rerender_clip(
        clip_id,
        mode="full",
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=fake_download,
        cut_fn=fake_cut,
        subtitle_fn=lambda *a, **kw: None,
        face_track_fn=lambda *a, **kw: None,
    )

    assert len(seen_cookie_contents) == 1
    assert "\r" not in seen_cookie_contents[0]
    assert ".youtube.com" in seen_cookie_contents[0]
    assert not seen_cookie_paths[0].exists()


def test_run_rerender_clip_regenerates_thumbnail_and_cleans_old_thumb(tmp_path: Path) -> None:
    from worker.main_rerender import run_rerender_clip

    settings = _make_settings(tmp_path)
    clip_id = "clip-thumb-uuid"
    queue_id = "queue-uuid-3"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 25.0,
        "hook_text": "Hook",
        "r2_object_key": "clips/abc123def45/clip_1.mp4",
        "clean_r2_object_key": "clips/abc123def45/clip_1_clean.mp4",
        "thumbnail_r2_object_key": "clips/abc123def45/clip_1_thumb.jpg",
        "subtitle_segments": [
            {"start": 0.8, "end": 1.5, "words": [{"word": "CUAN", "start": 0.9, "end": 1.4}]}
        ],
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {"id": clip_id}

    storage = MagicMock()
    storage.download_mp4.side_effect = lambda key, dest: (
        dest.parent.mkdir(parents=True, exist_ok=True),
        dest.write_bytes(b"clean-mp4"),
        dest,
    )[-1]
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/sub_clip-thu_123.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/sub_clip-thu_123.mp4",
    )
    storage.upload_jpeg.return_value = SimpleNamespace(
        object_key="clips/abc123def45/sub_clip-thu_123_thumb.jpg",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/sub_clip-thu_123_thumb.jpg",
    )

    def fake_burn(clean_p: Path, out_p: Path, ass_p: Path) -> Path:
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(b"burned-mp4")
        return out_p

    def fake_thumb(video_p: Path, thumb_p: Path, *, timestamp_ms: int) -> Path:
        assert timestamp_ms == 900
        thumb_p.parent.mkdir(parents=True, exist_ok=True)
        thumb_p.write_bytes(b"\xff\xd8\xff")
        return thumb_p

    run_rerender_clip(
        clip_id,
        mode="subtitle_only",
        settings=settings,
        repo=repo,
        storage=storage,
        burn_fn=fake_burn,
        thumb_fn=fake_thumb,
    )

    update_payload = repo.update_clip.call_args[0][1]
    assert update_payload["cover_timestamp_ms"] == 900
    assert update_payload["thumbnail_r2_object_key"] == "clips/abc123def45/sub_clip-thu_123_thumb.jpg"
    assert update_payload["thumbnail_url"] == "https://pub-demo.r2.dev/clips/abc123def45/sub_clip-thu_123_thumb.jpg"
    storage.delete_object.assert_any_call("clips/abc123def45/clip_1_thumb.jpg")


def test_run_rerender_clip_auto_mode_falls_back_to_full_when_clean_duration_mismatches(
    tmp_path: Path,
) -> None:
    settings = _make_settings(tmp_path)
    clip_id = "clip-auto-mismatch"
    queue_id = "queue-auto-mismatch"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 45.0,
        "r2_object_key": "clips/abc123def45/clip_1.mp4",
        "clean_r2_object_key": "clips/abc123def45/clip_1_clean.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123def45/clip_1.mp4",
        "subtitle_segments": [
            {
                "start": 0.2,
                "end": 1.1,
                "words": [{"word": "Gimana", "start": 0.2, "end": 1.1}],
            }
        ],
        "hook_text": "Hook",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {"id": clip_id}

    storage = MagicMock()
    storage.download_mp4.side_effect = lambda key, dest: (
        dest.parent.mkdir(parents=True, exist_ok=True),
        dest.write_bytes(b"stale-clean-mp4"),
        dest,
    )[-1]
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/retrim_clip-aut.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/retrim_clip-aut.mp4",
    )

    download_mock = MagicMock(
        side_effect=lambda url, s, e, wd, cookies_path=None: (
            wd.mkdir(parents=True, exist_ok=True),
            (wd / "seg.mp4").write_bytes(b"raw"),
            (wd / "seg.mp4", 5.0, 50.0),
        )[-1]
    )
    cut_mock = MagicMock(
        side_effect=lambda src, out, **kw: (
            out.parent.mkdir(parents=True, exist_ok=True),
            out.write_bytes(b"new-rendered"),
            out,
        )[-1]
    )
    burn_mock = MagicMock()

    result = run_rerender_clip(
        clip_id,
        mode="auto",
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=download_mock,
        cut_fn=cut_mock,
        burn_fn=burn_mock,
        subtitle_fn=lambda *a, **kw: None,
        face_track_fn=lambda *a, **kw: None,
        probe_duration_fn=lambda _path: 30.0,
    )

    assert result["status"] == "RERENDERED"
    assert result["mode"] == "full"
    download_mock.assert_called_once()
    cut_mock.assert_called_once()
    burn_mock.assert_not_called()


def test_run_rerender_clip_auto_mode_uses_fast_path_when_clean_duration_matches(
    tmp_path: Path,
) -> None:
    settings = _make_settings(tmp_path)
    clip_id = "clip-auto-match"
    queue_id = "queue-auto-match"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 45.0,
        "r2_object_key": "clips/abc123def45/clip_1.mp4",
        "clean_r2_object_key": "clips/abc123def45/clip_1_clean.mp4",
        "video_url": "https://pub-demo.r2.dev/clips/abc123def45/clip_1.mp4",
        "subtitle_segments": [
            {
                "start": 0.2,
                "end": 1.1,
                "words": [{"word": "Halo", "start": 0.2, "end": 1.1}],
            }
        ],
        "hook_text": "Hook",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
    }
    repo.update_clip.return_value = {"id": clip_id}

    storage = MagicMock()
    storage.download_mp4.side_effect = lambda key, dest: (
        dest.parent.mkdir(parents=True, exist_ok=True),
        dest.write_bytes(b"matching-clean-mp4"),
        dest,
    )[-1]
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/sub_clip-aut.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/sub_clip-aut.mp4",
    )

    download_mock = MagicMock()
    cut_mock = MagicMock()
    burn_mock = MagicMock(
        side_effect=lambda clean_p, out_p, ass_p: (
            out_p.parent.mkdir(parents=True, exist_ok=True),
            out_p.write_bytes(b"burned"),
            out_p,
        )[-1]
    )

    result = run_rerender_clip(
        clip_id,
        mode="auto",
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=download_mock,
        cut_fn=cut_mock,
        burn_fn=burn_mock,
        probe_duration_fn=lambda _path: 35.2,
    )

    assert result["status"] == "RERENDERED"
    assert result["mode"] == "subtitle_only"
    download_mock.assert_not_called()
    cut_mock.assert_not_called()
    burn_mock.assert_called_once()


def test_run_rerender_clip_full_mode_applies_memory_and_preserves_edited_words(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import worker.main_rerender as mr

    settings = _make_settings(tmp_path)
    clip_id = "clip-preserve-1"
    queue_id = "queue-preserve-1"

    repo = MagicMock()
    repo.get_clip.return_value = {
        "id": clip_id,
        "queue_id": queue_id,
        "start_time": 10.0,
        "end_time": 40.0,
        "r2_object_key": "clips/abc123def45/clip_1.mp4",
        "subtitle_edit_count": 3,
        "subtitle_segments": [
            {
                "start": 1.0,
                "end": 2.0,
                "words": [
                    {"word": "bisnis", "start": 1.0, "end": 1.4},
                    {"word": "riilnya", "start": 1.5, "end": 2.0},
                ],
            }
        ],
        "hook_text": "Hook",
        "validation_status": "PENDING_REVIEW",
    }
    repo.get_queue_item.return_value = {
        "id": queue_id,
        "youtube_url": "https://www.youtube.com/watch?v=abc123def45",
        "youtube_video_id": "abc123def45",
        "channel_id": "ch-1",
    }
    repo.get_subtitle_memory.return_value = {
        "rules": [
            {
                "wrong_text": "sahm",
                "correct_text": "saham",
                "scope": "GLOBAL",
                "occurrence_count": 5,
                "is_active": True,
                "auto_apply_rule": True,
            }
        ],
        "few_shot_examples": [],
    }
    repo.update_clip.return_value = {"id": clip_id}

    storage = MagicMock()
    storage.upload_mp4.return_value = SimpleNamespace(
        object_key="clips/abc123def45/retrim_clip-pre.mp4",
        public_url="https://pub-demo.r2.dev/clips/abc123def45/retrim_clip-pre.mp4",
    )

    seen_sub_kwargs: dict[str, object] = {}

    def fake_gen_subs(src_path, work_dir, **kwargs):
        seen_sub_kwargs.update(kwargs)
        ass_p = work_dir / "subtitles.ass"
        ass_p.parent.mkdir(parents=True, exist_ok=True)
        ass_p.write_text("initial", encoding="utf-8")
        return ass_p, [
            {
                "start": 1.0,
                "end": 2.0,
                "words": [
                    {"word": "bisnis", "start": 1.02, "end": 1.42},
                    {"word": "serialnya", "start": 1.52, "end": 2.02},
                ],
            },
            {
                "start": 25.0,
                "end": 26.0,
                "words": [
                    {"word": "beli", "start": 25.0, "end": 25.4},
                    {"word": "sahm", "start": 25.5, "end": 26.0},
                ],
            },
        ]

    monkeypatch.setattr(mr, "generate_clip_subtitles_with_segments", fake_gen_subs)

    captured_ass: list[str] = []

    def fake_burn(clean_p: Path, out_p: Path, ass_p: Path) -> Path:
        captured_ass.append(ass_p.read_text(encoding="utf-8"))
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(b"burned")
        return out_p

    result = mr.run_rerender_clip(
        clip_id,
        mode="full",
        prev_start_time=10.0,
        settings=settings,
        repo=repo,
        storage=storage,
        download_fn=lambda url, s, e, wd, cookies_path=None: (
            wd.mkdir(parents=True, exist_ok=True),
            (wd / "seg.mp4").write_bytes(b"raw"),
            (wd / "seg.mp4", 5.0, 45.0),
        )[-1],
        cut_fn=lambda src, out, **kw: (
            out.parent.mkdir(parents=True, exist_ok=True),
            out.write_bytes(b"clean"),
            out,
        )[-1],
        burn_fn=fake_burn,
        face_track_fn=lambda *a, **kw: None,
    )

    assert result["mode"] == "full"
    assert "saham" in str(seen_sub_kwargs.get("hotwords") or "")
    update_payload = repo.update_clip.call_args[0][1]
    segs = update_payload["subtitle_segments"]
    assert segs[0]["words"][1]["word"] == "riilnya"
    assert segs[1]["words"][1]["word"] == "saham"
    assert captured_ass and "RIILNYA" in captured_ass[0] and "SAHAM" in captured_ass[0]
