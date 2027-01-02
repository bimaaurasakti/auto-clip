import json
from pathlib import Path

from worker.ai_pipeline.schemas import (
    CuratedClip,
    MomentCandidate,
    Stage1Classification,
    Stage2Candidates,
    Stage3CuratedClips,
    StageResult,
    VideoInputContext,
)
from worker.config import Settings
from worker.main_clipper import run_local_clipper
from worker.media.cutter import MediaRenderError


def test_run_local_clipper_persists_valid_clips_on_partial_render_failure(tmp_path: Path) -> None:
    settings = Settings(
        gemini_api_key="key",
        model_stage1="m1",
        model_stage2="m2",
        model_stage3="m3",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=tmp_path / "work",
        output_dir=tmp_path / "out",
    )
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=vid1",
        youtube_video_id="vid1",
        title="Test Video",
        duration_seconds=300.0,
    )
    s1 = StageResult(
        data=Stage1Classification(
            genre="podcast", language="id", tone_style="casual",
            min_clip_sec=15, max_clip_sec=60, avoid_segments=[], curation_guidance="g",
        ),
        model_name="m1", stage="CLASSIFY", prompt_tokens=10, output_tokens=5,
    )
    s2 = StageResult(
        data=Stage2Candidates(candidates=[
            MomentCandidate(
                candidate_id=1, approx_start_sec=10, approx_end_sec=40,
                hook_reason="h", visual_notes="v", dialogue_snippet="d",
            )
        ]),
        model_name="m2", stage="SCAN", prompt_tokens=20, output_tokens=10,
    )
    s3 = StageResult(
        data=Stage3CuratedClips(clips=[
            CuratedClip(
                rank=1, virality_score=95, start_time=10.0, end_time=35.0,
                hook_text="Hook 1", yt_title="Clip 1 #Shorts", yt_description="D1",
                tiktok_caption="T1", ig_caption="I1", selection_rationale="R1",
            ),
            CuratedClip(
                rank=2, virality_score=80, start_time=50.0, end_time=75.0,
                hook_text="Hook 2", yt_title="Clip 2 #Shorts", yt_description="D2",
                tiktok_caption="T2", ig_caption="I2", selection_rationale="R2",
            ),
        ]),
        model_name="m3", stage="CURATE", prompt_tokens=30, output_tokens=15,
    )

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        p = output_dir / f"seg_{int(start_sec)}.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    def fake_cut(src, out, *, clip_start_sec, clip_end_sec, source_offset_sec=0.0, **kwargs):
        if clip_start_sec == 50.0:
            raise MediaRenderError("simulated error on clip 2")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"mp4")
        return out

    summary = run_local_clipper(
        ctx.youtube_url,
        settings=settings,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3,
        download_fn=fake_download,
        cut_fn=fake_cut,
    )

    assert len(summary["rendered_clips"]) == 1
    assert len(summary["errors"]) == 1
    manifest = Path(summary["manifest_path"])
    assert manifest.exists()
    data = json.loads(manifest.read_text(encoding="utf-8"))
    assert data["rendered_clips"][0]["rank"] == 1


def _make_cloud_settings(tmp_path: Path) -> Settings:
    return Settings(
        gemini_api_key="key",
        model_stage1="m1",
        model_stage2="m2",
        model_stage3="m3",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=tmp_path / "work",
        output_dir=tmp_path / "out",
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="srv-key",
        r2_account_id="acc1",
        r2_access_key_id="ak",
        r2_secret_access_key="sk",
        r2_bucket_name="autoclip",
        r2_public_url="https://cdn.example.com",
    )


def _sample_stage_outputs():
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=vid1",
        youtube_video_id="vid1",
        title="Cloud Test Video",
        duration_seconds=300.0,
    )
    s1 = StageResult(
        data=Stage1Classification(
            genre="podcast", language="id", tone_style="casual",
            min_clip_sec=15, max_clip_sec=60, avoid_segments=[], curation_guidance="g",
        ),
        model_name="m1", stage="CLASSIFY", prompt_tokens=10, output_tokens=5,
    )
    s2 = StageResult(
        data=Stage2Candidates(candidates=[
            MomentCandidate(
                candidate_id=1, approx_start_sec=10, approx_end_sec=40,
                hook_reason="h", visual_notes="v", dialogue_snippet="d",
            )
        ]),
        model_name="m2", stage="SCAN", prompt_tokens=20, output_tokens=10,
    )
    s3 = StageResult(
        data=Stage3CuratedClips(clips=[
            CuratedClip(
                rank=1, virality_score=95, start_time=10.0, end_time=35.0,
                hook_text="Hook 1", yt_title="Clip 1 #Shorts", yt_description="D1",
                tiktok_caption="T1", ig_caption="I1", selection_rationale="R1",
            ),
            CuratedClip(
                rank=2, virality_score=80, start_time=50.0, end_time=75.0,
                hook_text="Hook 2", yt_title="Clip 2 #Shorts", yt_description="D2",
                tiktok_caption="T2", ig_caption="I2", selection_rationale="R2",
            ),
        ]),
        model_name="m3", stage="CURATE", prompt_tokens=30, output_tokens=15,
    )
    return ctx, s1, s2, s3


class _LocalFakeRepo:
    def __init__(self, queue_rows: list[dict] | None = None) -> None:
        self.queue_rows = list(queue_rows or [])
        self.clips: list[dict] = []
        self.ai_logs: list[dict] = []

    def claim_next_queue_item(self):
        for row in self.queue_rows:
            if row["status"] == "QUEUED":
                row["status"] = "PROCESSING"
                return dict(row)
        return None

    def enqueue_video(self, *, youtube_url: str, youtube_video_id: str, title: str | None = None):
        row = {
            "id": "q-enq",
            "youtube_url": youtube_url,
            "youtube_video_id": youtube_video_id,
            "status": "QUEUED",
            "retry_count": 0,
        }
        self.queue_rows.append(row)
        return dict(row)

    def mark_queue_processing(self, queue_id: str):
        for row in self.queue_rows:
            if row["id"] == queue_id:
                row["status"] = "PROCESSING"
                return dict(row)
        raise RuntimeError(f"missing {queue_id}")

    def insert_ai_logs_from_results(self, queue_id, stage_results, *, status: str = "SUCCESS"):
        created = [
            {
                "queue_id": queue_id,
                "model_name": r.model_name,
                "stage": r.stage,
                "prompt_tokens": r.prompt_tokens,
                "output_tokens": r.output_tokens,
                "status": status,
            }
            for r in stage_results
        ]
        self.ai_logs.extend(created)
        return created

    def insert_clip(
        self,
        *,
        queue_id: str,
        clip: CuratedClip,
        r2_object_key: str,
        video_url: str,
        clean_r2_object_key: str | None = None,
        thumbnail_url: str | None = None,
        thumbnail_r2_object_key: str | None = None,
        cover_timestamp_ms: int | None = None,
        subtitle_segments: list[dict] | None = None,
    ):
        row = {
            "id": f"clip-{len(self.clips) + 1}",
            "queue_id": queue_id,
            "r2_object_key": r2_object_key,
            "video_url": video_url,
            "clean_r2_object_key": clean_r2_object_key,
            "thumbnail_url": thumbnail_url,
            "thumbnail_r2_object_key": thumbnail_r2_object_key,
            "cover_timestamp_ms": cover_timestamp_ms,
            "subtitle_segments": subtitle_segments or [],
            "validation_status": "PENDING_REVIEW",
            "yt_title": clip.yt_title,
        }
        self.clips.append(row)
        return dict(row)

    def get_top_performing_clips(self, *, limit: int = 5, min_views: int = 1):
        return list(getattr(self, "top_clips", []))[:limit]

    def mark_queue_completed(self, queue_id: str, *, title: str | None = None, error_log: str | None = None):
        for row in self.queue_rows:
            if row["id"] == queue_id:
                row["status"] = "COMPLETED"
                row["title"] = title
                row["error_log"] = error_log
                return dict(row)
        raise RuntimeError(f"missing {queue_id}")

    def mark_queue_retry_or_failed(self, queue_id: str, *, current_retry_count: int, error_log: str, max_retries: int = 3):
        for row in self.queue_rows:
            if row["id"] == queue_id:
                row["retry_count"] = current_retry_count + 1
                row["status"] = "FAILED" if row["retry_count"] >= max_retries else "RETRY_TOMORROW"
                row["error_log"] = error_log
                return dict(row)
        raise RuntimeError(f"missing {queue_id}")

    def mark_queue_failed(self, queue_id: str, *, error_log: str):
        for row in self.queue_rows:
            if row["id"] == queue_id:
                row["status"] = "FAILED"
                row["error_log"] = error_log
                return dict(row)
        raise RuntimeError(f"missing {queue_id}")

    def mark_queue_skipped(self, queue_id: str, *, title: str | None = None, reason: str | None = None):
        for row in self.queue_rows:
            if row["id"] == queue_id:
                row["status"] = "SKIPPED"
                if title is not None:
                    row["title"] = title
                row["error_log"] = reason
                return dict(row)
        raise RuntimeError(f"missing {queue_id}")


class _LocalFakeStorage:
    def __init__(self) -> None:
        self.uploads: list[tuple[Path, str]] = []

    def upload_mp4(self, file_path: Path, object_key: str):
        from worker.utils.r2_storage import R2UploadResult

        self.uploads.append((file_path, object_key))
        return R2UploadResult(
            object_key=object_key,
            public_url=f"https://cdn.example.com/{object_key}",
        )

    def upload_jpeg(self, file_path: Path, object_key: str):
        return self.upload_mp4(file_path, object_key)


def test_run_cloud_clipper_returns_idle_when_queue_empty(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    settings = _make_cloud_settings(tmp_path)
    result = run_cloud_clipper(
        settings=settings,
        repo=_LocalFakeRepo(),
        storage=_LocalFakeStorage(),
        genai_client=object(),
    )
    assert result["status"] == "IDLE"


def test_run_cloud_clipper_uploads_valid_clips_and_logs_ai_usage(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-100",
                "youtube_url": "https://www.youtube.com/watch?v=vid1",
                "youtube_video_id": "vid1",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    storage = _LocalFakeStorage()
    ctx, s1, s2, s3 = _sample_stage_outputs()

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        p = output_dir / f"seg_{int(start_sec)}.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    def fake_cut(src, out, *, clip_start_sec, clip_end_sec, source_offset_sec=0.0, **kwargs):
        if clip_start_sec == 50.0:
            raise MediaRenderError("ffmpeg failed on clip 2")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"mp4-binary")
        return out

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=storage,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3,
        download_fn=fake_download,
        cut_fn=fake_cut,
    )

    assert result["status"] == "COMPLETED"
    assert len(result["uploaded_clips"]) == 1
    assert result["uploaded_clips"][0]["video_url"] == "https://cdn.example.com/clips/vid1/clip_1.mp4"

    # R2 received upload and local rendered mp4 was cleaned up
    assert len(storage.uploads) == 1
    assert not (settings.output_dir / "vid1" / "clip_1.mp4").exists()

    # Supabase tables updated
    assert repo.queue_rows[0]["status"] == "COMPLETED"
    assert repo.queue_rows[0]["title"] == "Cloud Test Video"
    assert "clip_rank_2" in repo.queue_rows[0]["error_log"]
    assert len(repo.clips) == 1
    assert repo.clips[0]["validation_status"] == "PENDING_REVIEW"
    assert len(repo.ai_logs) == 3


def test_run_cloud_clipper_marks_retry_tomorrow_on_rate_limit(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper
    from worker.utils.retry import RateLimitExhaustedError

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-429",
                "youtube_url": "https://www.youtube.com/watch?v=vid1",
                "youtube_video_id": "vid1",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    ctx, s1, _, _ = _sample_stage_outputs()

    def raise_429(*args, **kwargs):
        raise RateLimitExhaustedError("429 quota exceeded")

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=_LocalFakeStorage(),
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=raise_429,
    )

    assert result["status"] == "RETRY_TOMORROW"
    assert repo.queue_rows[0]["status"] == "RETRY_TOMORROW"
    assert repo.queue_rows[0]["retry_count"] == 1
    assert len(repo.ai_logs) == 1  # Stage 1 token usage still recorded


def test_run_cloud_clipper_marks_failed_on_fatal_error(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-fail",
                "youtube_url": "https://www.youtube.com/watch?v=vid1",
                "youtube_video_id": "vid1",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    ctx, s1, s2, s3 = _sample_stage_outputs()

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        p = output_dir / "seg.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    def always_fail_cut(*args, **kwargs):
        raise MediaRenderError("broken stream")

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=_LocalFakeStorage(),
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3,
        download_fn=fake_download,
        cut_fn=always_fail_cut,
    )

    assert result["status"] == "FAILED"
    assert repo.queue_rows[0]["status"] == "FAILED"


def test_main_routes_local_and_cloud_cli_modes(monkeypatch, tmp_path: Path) -> None:
    import sys
    from worker import main_clipper

    calls: list[tuple[str, dict]] = []
    settings = _make_cloud_settings(tmp_path)

    monkeypatch.setattr(main_clipper, "load_settings", lambda **kwargs: (calls.append(("load", kwargs)) or settings))
    monkeypatch.setattr(main_clipper, "run_local_clipper", lambda url, **kwargs: (calls.append(("local", {"url": url})) or {"ok": True}))
    monkeypatch.setattr(main_clipper, "run_cloud_clipper", lambda **kwargs: (calls.append(("cloud", kwargs)) or {"status": "IDLE"}))

    monkeypatch.setattr(sys, "argv", ["main_clipper", "--url", "https://youtu.be/abc"])
    main_clipper.main()

    monkeypatch.setattr(sys, "argv", ["main_clipper"])
    main_clipper.main()

    monkeypatch.setattr(sys, "argv", ["main_clipper", "--url", "https://youtu.be/abc", "--cloud"])
    main_clipper.main()

    assert calls[0] == ("load", {"require_gemini_key": True, "require_cloud": False})
    assert calls[1] == ("local", {"url": "https://youtu.be/abc"})
    assert calls[2] == ("load", {"require_gemini_key": True, "require_cloud": True})
    assert calls[3][0] == "cloud" and calls[3][1]["youtube_url"] is None
    assert calls[4] == ("load", {"require_gemini_key": True, "require_cloud": True})
    assert calls[5][0] == "cloud" and calls[5][1]["youtube_url"] == "https://youtu.be/abc"


def test_run_cloud_clipper_injects_few_shot_examples_and_framing_plan(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper
    from worker.media.face_tracker import FramingPlan

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-fs",
                "youtube_url": "https://www.youtube.com/watch?v=vid1",
                "youtube_video_id": "vid1",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    repo.top_clips = [
        {
            "id": "top-1",
            "hook_text": "Top Viral Hook",
            "yt_title": "Viral Title #Shorts",
            "tiktok_caption": "TT",
            "ig_caption": "IG",
            "start_time": 0.0,
            "end_time": 28.0,
            "views_count": 25000,
            "likes_count": 1500,
            "comments_count": 120,
        }
    ]
    repo.get_negative_feedback_clips = lambda limit=3, exclude_ids=None: [
        {
            "id": "neg-1",
            "validation_status": "REJECTED",
            "hook_text": "Weak Generic Hook",
            "start_time": 0.0,
            "end_time": 24.0,
            "views_count": 0,
        }
    ]
    storage = _LocalFakeStorage()
    ctx, s1, s2, s3 = _sample_stage_outputs()

    captured_stage3_kwargs: dict = {}
    captured_cut_kwargs: dict = {}

    def fake_stage3(client, stage1, stage2, **kwargs):
        captured_stage3_kwargs.update(kwargs)
        return s3

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        p = output_dir / f"seg_{int(start_sec)}.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    expected_plan = FramingPlan(mode="single_speaker", source_width=1920, source_height=1080, keyframes=((0.0, 0.3),))

    def fake_cut(src, out, **kwargs):
        captured_cut_kwargs.update(kwargs)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"mp4-binary")
        return out

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=storage,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=fake_stage3,
        download_fn=fake_download,
        cut_fn=fake_cut,
        face_track_fn=lambda *a, **k: expected_plan,
    )

    assert result["status"] == "COMPLETED"
    assert "few_shot_examples" in captured_stage3_kwargs
    assert captured_stage3_kwargs["few_shot_examples"][0]["hook_text"] == "Top Viral Hook"
    assert "negative_examples" in captured_stage3_kwargs
    assert captured_stage3_kwargs["negative_examples"][0]["hook_text"] == "Weak Generic Hook"
    assert captured_stage3_kwargs["negative_examples"][0]["signal"] == "REJECTED_BY_ADMIN"
    assert captured_cut_kwargs["framing_plan"] == expected_plan


def test_run_cloud_clipper_generates_and_uploads_thumbnail_metadata(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-thumb",
                "youtube_url": "https://www.youtube.com/watch?v=vid1",
                "youtube_video_id": "vid1",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    storage = _LocalFakeStorage()
    ctx, s1, s2, s3 = _sample_stage_outputs()

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        p = output_dir / f"seg_{int(start_sec)}.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    def fake_cut(src, out, **kwargs):
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"mp4-binary")
        return out

    def fake_thumb(video_path: Path, thumb_path: Path, *, timestamp_ms: int):
        thumb_path.parent.mkdir(parents=True, exist_ok=True)
        thumb_path.write_bytes(b"\xff\xd8\xff")
        return thumb_path

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=storage,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3,
        download_fn=fake_download,
        cut_fn=fake_cut,
        thumb_fn=fake_thumb,
    )

    assert result["status"] == "COMPLETED"
    assert len(repo.clips) == 2
    first_clip = repo.clips[0]
    assert first_clip["cover_timestamp_ms"] == 1000
    assert first_clip["thumbnail_r2_object_key"] == "clips/vid1/clip_1_thumb.jpg"
    assert first_clip["thumbnail_url"] == "https://cdn.example.com/clips/vid1/clip_1_thumb.jpg"


def test_run_cloud_clipper_skips_when_paused_unless_forced_or_url(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    class _PausedRepo:
        def __init__(self, paused: bool) -> None:
            self._paused = paused
            self.claimed = 0
            self.enqueued = 0

        def is_queue_paused(self) -> bool:
            return self._paused

        def claim_next_queue_item(self):
            self.claimed += 1
            return None

        def enqueue_video(self, *, youtube_url: str, youtube_video_id: str):
            self.enqueued += 1
            return {"id": "q-1", "youtube_url": youtube_url, "youtube_video_id": youtube_video_id}

        def mark_queue_processing(self, queue_id: str):
            return {"id": queue_id, "youtube_url": "https://www.youtube.com/watch?v=vid1", "retry_count": 0}

    settings = _make_cloud_settings(tmp_path)

    # 1. Scheduled run while paused -> returns PAUSED without claiming
    repo_paused = _PausedRepo(paused=True)
    res_paused = run_cloud_clipper(
        settings=settings,
        repo=repo_paused,
        storage=object(),
        genai_client=object(),
    )
    assert res_paused["status"] == "PAUSED"
    assert repo_paused.claimed == 0

    # 2. Manual override (force=True) while paused -> proceeds to claim
    repo_forced = _PausedRepo(paused=True)
    res_forced = run_cloud_clipper(
        settings=settings,
        repo=repo_forced,
        storage=object(),
        genai_client=object(),
        force=True,
    )
    assert res_forced["status"] == "IDLE"
    assert repo_forced.claimed == 1

    # 3. Not paused -> proceeds to claim
    repo_active = _PausedRepo(paused=False)
    res_active = run_cloud_clipper(
        settings=settings,
        repo=repo_active,
        storage=object(),
        genai_client=object(),
    )
    assert res_active["status"] == "IDLE"
    assert repo_active.claimed == 1


def test_run_cloud_clipper_skips_early_when_stage2_returns_no_candidates(tmp_path: Path) -> None:
    from worker.main_clipper import run_cloud_clipper

    settings = _make_cloud_settings(tmp_path)
    repo = _LocalFakeRepo(
        [
            {
                "id": "q-skip-s2",
                "youtube_url": "https://www.youtube.com/watch?v=4V8JesiPtEs",
                "youtube_video_id": "4V8JesiPtEs",
                "queue_order": 1,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    storage = _LocalFakeStorage()
    ctx, s1, _, _ = _sample_stage_outputs()
    s2_empty = StageResult(
        data=Stage2Candidates(
            candidates=[],
            skip_reason="Video hanya berisi footage dokumentasi tanpa hook viral.",
        ),
        model_name="m2",
        stage="SCAN",
        prompt_tokens=20,
        output_tokens=10,
    )

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Should not be called when Stage 2 returns 0 candidates")

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=storage,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2_empty,
        stage3_fn=fail_if_called,
        download_fn=fail_if_called,
        cut_fn=fail_if_called,
    )

    assert result["status"] == "SKIPPED"
    assert "footage dokumentasi" in result["skip_reason"]
    assert repo.queue_rows[0]["status"] == "SKIPPED"
    assert repo.queue_rows[0]["title"] == "Cloud Test Video"
    assert "footage dokumentasi" in repo.queue_rows[0]["error_log"]
    assert len(repo.clips) == 0
    assert len(storage.uploads) == 0
    assert len(repo.ai_logs) == 2
    assert all(log["status"] == "SUCCESS" for log in repo.ai_logs)


def test_run_cloud_clipper_skips_on_empty_stage3_and_filters_by_min_virality_score(tmp_path: Path, monkeypatch) -> None:
    from worker.main_clipper import run_cloud_clipper

    telegram_calls: list[dict] = []
    monkeypatch.setattr("worker.main_clipper.send_clip_preview", lambda *a, **k: telegram_calls.append({"a": a, "k": k}))

    # Case A: Stage 3 explicitly returns 0 clips
    settings_a = Settings(
        **{
            **_make_cloud_settings(tmp_path / "a").__dict__,
            "telegram_bot_token": "bot-tok",
            "telegram_chat_id": "123",
            "min_virality_score": 70,
        }
    )
    repo_a = _LocalFakeRepo(
        [{"id": "q-a", "youtube_url": "https://www.youtube.com/watch?v=vid1", "youtube_video_id": "vid1", "queue_order": 1, "status": "QUEUED", "retry_count": 0}]
    )
    ctx, s1, s2, _ = _sample_stage_outputs()
    s3_empty = StageResult(
        data=Stage3CuratedClips(clips=[], skip_reason="Tidak ada hook yang kuat untuk short-form."),
        model_name="m3",
        stage="CURATE",
        prompt_tokens=30,
        output_tokens=15,
    )

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Download/render should not run for skipped video")

    res_a = run_cloud_clipper(
        settings=settings_a,
        repo=repo_a,
        storage=_LocalFakeStorage(),
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3_empty,
        download_fn=fail_if_called,
        cut_fn=fail_if_called,
    )
    assert res_a["status"] == "SKIPPED"
    assert repo_a.queue_rows[0]["status"] == "SKIPPED"
    assert "hook yang kuat" in repo_a.queue_rows[0]["error_log"]
    assert len(repo_a.ai_logs) == 3
    assert len(telegram_calls) == 0

    # Case B: All clips below min_virality_score (70)
    repo_b = _LocalFakeRepo(
        [{"id": "q-b", "youtube_url": "https://www.youtube.com/watch?v=vid1", "youtube_video_id": "vid1", "queue_order": 1, "status": "QUEUED", "retry_count": 0}]
    )
    s3_low = StageResult(
        data=Stage3CuratedClips(
            clips=[
                CuratedClip(
                    rank=1, virality_score=64, start_time=10.0, end_time=35.0,
                    hook_text="Hook lemah", yt_title="Lemah #Shorts", yt_description="D",
                    tiktok_caption="T", ig_caption="I", selection_rationale="Weak",
                ),
                CuratedClip(
                    rank=2, virality_score=50, start_time=50.0, end_time=75.0,
                    hook_text="Hook lebih lemah", yt_title="Lebih lemah #Shorts", yt_description="D",
                    tiktok_caption="T", ig_caption="I", selection_rationale="Weaker",
                ),
            ]
        ),
        model_name="m3",
        stage="CURATE",
        prompt_tokens=30,
        output_tokens=15,
    )
    res_b = run_cloud_clipper(
        settings=settings_a,
        repo=repo_b,
        storage=_LocalFakeStorage(),
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3_low,
        download_fn=fail_if_called,
        cut_fn=fail_if_called,
    )
    assert res_b["status"] == "SKIPPED"
    assert repo_b.queue_rows[0]["status"] == "SKIPPED"
    assert "70" in repo_b.queue_rows[0]["error_log"]
    assert "64" in repo_b.queue_rows[0]["error_log"]
    assert len(telegram_calls) == 0

    # Case C: Mixed scores (85 passes, 60 filtered out) -> only rank 1 rendered & uploaded
    repo_c = _LocalFakeRepo(
        [{"id": "q-c", "youtube_url": "https://www.youtube.com/watch?v=vid1", "youtube_video_id": "vid1", "queue_order": 1, "status": "QUEUED", "retry_count": 0}]
    )
    storage_c = _LocalFakeStorage()
    s3_mixed = StageResult(
        data=Stage3CuratedClips(
            clips=[
                CuratedClip(
                    rank=1, virality_score=85, start_time=10.0, end_time=35.0,
                    hook_text="Hook kuat", yt_title="Kuat #Shorts", yt_description="D",
                    tiktok_caption="T", ig_caption="I", selection_rationale="Strong",
                ),
                CuratedClip(
                    rank=2, virality_score=60, start_time=50.0, end_time=75.0,
                    hook_text="Hook lemah", yt_title="Lemah #Shorts", yt_description="D",
                    tiktok_caption="T", ig_caption="I", selection_rationale="Weak",
                ),
            ]
        ),
        model_name="m3",
        stage="CURATE",
        prompt_tokens=30,
        output_tokens=15,
    )
    downloaded_starts: list[float] = []

    def fake_download(url, start_sec, end_sec, output_dir, **kwargs):
        downloaded_starts.append(start_sec)
        p = output_dir / f"seg_{int(start_sec)}.mp4"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"src")
        return p, start_sec, end_sec

    def fake_cut(src, out, **kwargs):
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"mp4-binary")
        return out

    res_c = run_cloud_clipper(
        settings=settings_a,
        repo=repo_c,
        storage=storage_c,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3_mixed,
        download_fn=fake_download,
        cut_fn=fake_cut,
    )
    assert res_c["status"] == "COMPLETED"
    assert downloaded_starts == [10.0]
    assert len(repo_c.clips) == 1
    assert repo_c.clips[0]["yt_title"] == "Kuat #Shorts"


def test_run_local_clipper_returns_skipped_manifest_when_all_clips_below_threshold(tmp_path: Path) -> None:
    settings = Settings(
        gemini_api_key="key",
        model_stage1="m1",
        model_stage2="m2",
        model_stage3="m3",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=tmp_path / "work",
        output_dir=tmp_path / "out",
        min_virality_score=75,
    )
    ctx, s1, s2, _ = _sample_stage_outputs()
    s3_low = StageResult(
        data=Stage3CuratedClips(
            clips=[
                CuratedClip(
                    rank=1, virality_score=60, start_time=10.0, end_time=35.0,
                    hook_text="Weak", yt_title="Weak #Shorts", yt_description="D",
                    tiktok_caption="T", ig_caption="I", selection_rationale="Weak",
                )
            ]
        ),
        model_name="m3",
        stage="CURATE",
        prompt_tokens=30,
        output_tokens=15,
    )

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Download/render should not run for skipped local video")

    summary = run_local_clipper(
        ctx.youtube_url,
        settings=settings,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3_low,
        download_fn=fail_if_called,
        cut_fn=fail_if_called,
    )
    assert summary["status"] == "SKIPPED"
    assert summary["rendered_clips"] == []
    assert "75" in summary["skip_reason"]
    assert Path(summary["manifest_path"]).exists()


def test_run_cloud_clipper_marks_retry_tomorrow_and_fails_fast_on_clip_bot_block(
    tmp_path: Path,
) -> None:
    from worker.main_clipper import run_cloud_clipper
    from worker.media.downloader import BotBlockError

    settings = _make_cloud_settings(tmp_path)
    ctx, s1, s2, s3 = _sample_stage_outputs()
    repo = _LocalFakeRepo(
        queue_rows=[
            {
                "id": "q-bot-block",
                "youtube_url": ctx.youtube_url,
                "youtube_video_id": ctx.youtube_video_id,
                "status": "QUEUED",
                "retry_count": 0,
            }
        ]
    )
    storage = _LocalFakeStorage()
    download_calls = 0

    def fake_download(*args, **kwargs):
        nonlocal download_calls
        download_calls += 1
        raise BotBlockError(
            "YouTube blocked unauthenticated yt-dlp access from this runner IP."
        )

    def fail_if_cut_called(*args, **kwargs):
        raise AssertionError("cut_fn should not be called after BotBlockError")

    result = run_cloud_clipper(
        settings=settings,
        repo=repo,
        storage=storage,
        genai_client=object(),
        fetch_context_fn=lambda *a, **k: ctx,
        stage1_fn=lambda *a, **k: s1,
        stage2_fn=lambda *a, **k: s2,
        stage3_fn=lambda *a, **k: s3,
        download_fn=fake_download,
        cut_fn=fail_if_cut_called,
    )

    assert download_calls == 1
    assert result["status"] == "RETRY_TOMORROW"
    assert repo.queue_rows[0]["status"] == "RETRY_TOMORROW"
    assert repo.queue_rows[0]["retry_count"] == 1
    assert "blocked unauthenticated yt-dlp" in repo.queue_rows[0]["error_log"]

