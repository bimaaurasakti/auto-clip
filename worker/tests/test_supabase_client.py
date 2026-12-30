from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
import uuid

import pytest

from worker.ai_pipeline.schemas import CuratedClip, Stage1Classification, StageResult
from worker.config import Settings
from worker.utils.supabase_client import SupabaseRepoError, SupabaseRepository


class InMemoryTableQuery:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows
        self._op: str = "select"
        self._payload: Any = None
        self._on_conflict: str | None = None
        self._filters: list[tuple[str, str, Any]] = []
        self._orders: list[tuple[str, bool]] = []
        self._limit: int | None = None
        self._range: tuple[int, int] | None = None

    def select(self, *_cols: str) -> InMemoryTableQuery:
        self._op = "select"
        return self

    def insert(self, payload: dict[str, Any] | list[dict[str, Any]]) -> InMemoryTableQuery:
        self._op = "insert"
        self._payload = payload
        return self

    def upsert(
        self,
        payload: dict[str, Any] | list[dict[str, Any]],
        *,
        on_conflict: str | None = None,
    ) -> InMemoryTableQuery:
        self._op = "upsert"
        self._payload = payload
        self._on_conflict = on_conflict
        return self

    def update(self, payload: dict[str, Any]) -> InMemoryTableQuery:
        self._op = "update"
        self._payload = payload
        return self

    def eq(self, col: str, val: Any) -> InMemoryTableQuery:
        self._filters.append(("eq", col, val))
        return self

    def lt(self, col: str, val: Any) -> InMemoryTableQuery:
        self._filters.append(("lt", col, val))
        return self

    def lte(self, col: str, val: Any) -> InMemoryTableQuery:
        self._filters.append(("lte", col, val))
        return self

    def gte(self, col: str, val: Any) -> InMemoryTableQuery:
        self._filters.append(("gte", col, val))
        return self

    def in_(self, col: str, vals: list[Any]) -> InMemoryTableQuery:
        self._filters.append(("in", col, set(vals)))
        return self

    def order(self, col: str, *, desc: bool = False) -> InMemoryTableQuery:
        self._orders.append((col, desc))
        return self

    def limit(self, count: int) -> InMemoryTableQuery:
        self._limit = count
        return self

    def range(self, start: int, end: int) -> InMemoryTableQuery:
        self._range = (start, end)
        return self

    def _matches(self, row: dict[str, Any]) -> bool:
        for op, col, val in self._filters:
            cur = row.get(col)
            if op == "eq" and cur != val:
                return False
            if op == "lt":
                if cur is None or not (cur < val):
                    return False
            if op == "lte":
                if cur is None or not (cur <= val):
                    return False
            if op == "gte":
                if cur is None or not (cur >= val):
                    return False
            if op == "in" and cur not in val:
                return False
        return True

    def execute(self) -> SimpleNamespace:
        if self._op == "upsert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            results = []
            conflict_col = (self._on_conflict or "id").split(",")[0].strip()
            for item in items:
                existing = next(
                    (r for r in self._rows if r.get(conflict_col) == item.get(conflict_col)),
                    None,
                )
                if existing is not None:
                    existing.update(item)
                    results.append(dict(existing))
                else:
                    record = dict(item)
                    self._rows.append(record)
                    results.append(dict(record))
            return SimpleNamespace(data=results)

        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                record = {"id": str(uuid.uuid4()), **item}
                self._rows.append(record)
                inserted.append(dict(record))
            return SimpleNamespace(data=inserted)

        matched = [row for row in self._rows if self._matches(row)]
        if self._op == "update":
            updated = []
            for row in matched:
                row.update(self._payload)
                updated.append(dict(row))
            return SimpleNamespace(data=updated)

        # select
        for col, desc in reversed(self._orders):
            matched.sort(key=lambda r, c=col: (r.get(c) is None, r.get(c) if r.get(c) is not None else 0), reverse=desc)
        if self._range is not None:
            start, end = self._range
            matched = matched[start : end + 1]
        if self._limit is not None:
            matched = matched[: self._limit]
        return SimpleNamespace(data=[dict(r) for r in matched])


class FakeSupabaseClient:
    def __init__(self) -> None:
        self.tables: dict[str, list[dict[str, Any]]] = {
            "video_queue": [],
            "clips": [],
            "monitored_channels": [],
            "ai_logs": [],
            "app_settings": [],
        }

    def table(self, name: str) -> InMemoryTableQuery:
        return InMemoryTableQuery(self.tables[name])


def test_pick_and_claim_next_queue_item_respects_strict_fifo_without_skipping_retries() -> None:
    fake = FakeSupabaseClient()
    now = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
    fake.tables["video_queue"] = [
        {
            "id": "q-retry-first",
            "youtube_url": "https://youtu.be/aaa",
            "youtube_video_id": "aaa",
            "queue_order": 1,
            "status": "RETRY_TOMORROW",
            "retry_count": 1,
            "processed_at": (now - timedelta(hours=3)).isoformat(),
        },
        {
            "id": "q-retry-exhausted",
            "youtube_url": "https://youtu.be/bbb",
            "youtube_video_id": "bbb",
            "queue_order": 2,
            "status": "RETRY_TOMORROW",
            "retry_count": 3,
            "processed_at": (now - timedelta(hours=24)).isoformat(),
        },
        {
            "id": "q-queued-2",
            "youtube_url": "https://youtu.be/ccc",
            "youtube_video_id": "ccc",
            "queue_order": 4,
            "status": "QUEUED",
            "retry_count": 0,
            "processed_at": None,
        },
        {
            "id": "q-queued-1",
            "youtube_url": "https://youtu.be/ddd",
            "youtube_video_id": "ddd",
            "queue_order": 3,
            "status": "QUEUED",
            "retry_count": 0,
            "processed_at": None,
        },
    ]
    repo = SupabaseRepository(fake)

    # Strict FIFO: q-retry-first (queue_order=1) must be retried before moving to q-queued-1 (queue_order=3)
    claimed = repo.claim_next_queue_item(now=now)
    assert claimed is not None
    assert claimed["id"] == "q-retry-first"
    assert claimed["status"] == "PROCESSING"

    # Next claim skips q-retry-exhausted (retry_count >= 3) and picks q-queued-1 (queue_order=3)
    claimed2 = repo.claim_next_queue_item(now=now)
    assert claimed2 is not None
    assert claimed2["id"] == "q-queued-1"

    # Next claim gets q-queued-2 (queue_order=4)
    claimed3 = repo.claim_next_queue_item(now=now)
    assert claimed3 is not None
    assert claimed3["id"] == "q-queued-2"

    # Now only q-retry-exhausted remains -> not eligible
    assert repo.claim_next_queue_item(now=now) is None


def test_retry_or_failed_state_machine_transitions_at_max_retries() -> None:
    fake = FakeSupabaseClient()
    fake.tables["video_queue"] = [
        {"id": "q1", "youtube_url": "u", "youtube_video_id": "v1", "status": "PROCESSING", "retry_count": 1},
        {"id": "q2", "youtube_url": "u2", "youtube_video_id": "v2", "status": "PROCESSING", "retry_count": 2},
    ]
    repo = SupabaseRepository(fake)

    r1 = repo.mark_queue_retry_or_failed("q1", current_retry_count=1, error_log="429 rate limit")
    assert r1["status"] == "RETRY_TOMORROW"
    assert r1["retry_count"] == 2
    assert "429" in r1["error_log"]

    r2 = repo.mark_queue_retry_or_failed("q2", current_retry_count=2, error_log="yt-dlp bot block")
    assert r2["status"] == "FAILED"
    assert r2["retry_count"] == 3


def test_insert_clip_and_ai_logs_from_stage_results() -> None:
    fake = FakeSupabaseClient()
    repo = SupabaseRepository(fake)

    clip = CuratedClip(
        rank=1,
        virality_score=91,
        start_time=12.5,
        end_time=45.0,
        hook_text="Hook!",
        yt_title="Judul Shorts #Shorts",
        yt_description="Desc",
        tiktok_caption="TikTok cap",
        ig_caption="IG cap",
        selection_rationale="Strong hook",
    )
    inserted_clip = repo.insert_clip(
        queue_id="q1",
        clip=clip,
        r2_object_key="clips/vid1/clip_1.mp4",
        video_url="https://cdn.example.com/clips/vid1/clip_1.mp4",
    )
    assert inserted_clip["queue_id"] == "q1"
    assert inserted_clip["validation_status"] == "PENDING_REVIEW"
    assert inserted_clip["target_platforms"] == ["youtube", "tiktok", "instagram"]
    assert inserted_clip["yt_title"] == "Judul Shorts #Shorts"

    s1 = StageResult(
        data=Stage1Classification(
            genre="podcast",
            language="id",
            tone_style="casual",
            min_clip_sec=15,
            max_clip_sec=60,
            avoid_segments=[],
            curation_guidance="focus hook",
        ),
        model_name="gemini-3.5-flash-lite",
        stage="CLASSIFY",
        prompt_tokens=120,
        output_tokens=45,
    )
    logs = repo.insert_ai_logs_from_results("q1", [s1], status="SUCCESS")
    assert len(logs) == 1
    assert logs[0]["stage"] == "CLASSIFY"
    assert logs[0]["prompt_tokens"] == 120
    assert logs[0]["output_tokens"] == 45
    assert logs[0]["status"] == "SUCCESS"


def test_enqueue_video_is_idempotent_by_video_id() -> None:
    fake = FakeSupabaseClient()
    repo = SupabaseRepository(fake)

    first = repo.enqueue_video(youtube_url="https://youtu.be/abc", youtube_video_id="abc", title="First")
    second = repo.enqueue_video(youtube_url="https://youtu.be/abc", youtube_video_id="abc", title="Duplicate")

    assert first["id"] == second["id"]
    assert len(fake.tables["video_queue"]) == 1


def test_from_settings_uses_service_role_key(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_create_client(url: str, key: str):
        captured["url"] = url
        captured["key"] = key
        return FakeSupabaseClient()

    monkeypatch.setattr("worker.utils.supabase_client.create_client", fake_create_client)

    settings = Settings(
        gemini_api_key="g",
        model_stage1="m1",
        model_stage2="m2",
        model_stage3="m3",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=Path("./tmp_media"),
        output_dir=Path("./output_clips"),
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="service-role-secret",
    )
    repo = SupabaseRepository.from_settings(settings)

    assert isinstance(repo, SupabaseRepository)
    assert captured == {"url": "https://demo.supabase.co", "key": "service-role-secret"}


def test_wraps_client_exceptions_into_supabase_repo_error() -> None:
    class FailingClient:
        def table(self, _name: str):
            raise RuntimeError("network down")

    repo = SupabaseRepository(FailingClient())
    with pytest.raises(SupabaseRepoError, match="network down"):
        repo.pick_next_queue_item()


def test_scheduler_and_analytics_repository_queries() -> None:
    fake = FakeSupabaseClient()
    now = datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc)
    fake.tables["clips"] = [
        {
            "id": "c-due",
            "validation_status": "PUBLISHING",
            "scheduled_at": "2026-12-11T11:30:00+00:00",
            "views_count": 0,
            "likes_count": 0,
            "comments_count": 0,
            "created_at": "2026-12-11T08:00:00+00:00",
        },
        {
            "id": "c-future",
            "validation_status": "PUBLISHING",
            "scheduled_at": "2026-12-11T15:00:00+00:00",
            "views_count": 0,
            "likes_count": 0,
            "comments_count": 0,
            "created_at": "2026-12-11T09:00:00+00:00",
        },
        {
            "id": "c-top-1",
            "validation_status": "PUBLISHED",
            "scheduled_at": None,
            "views_count": 4200,
            "likes_count": 310,
            "comments_count": 45,
            "created_at": "2026-12-09T08:00:00+00:00",
        },
        {
            "id": "c-top-2",
            "validation_status": "PUBLISHED",
            "scheduled_at": None,
            "views_count": 12000,
            "likes_count": 900,
            "comments_count": 120,
            "created_at": "2026-12-10T08:00:00+00:00",
        },
        {
            "id": "c-zero",
            "validation_status": "PUBLISHED",
            "scheduled_at": None,
            "views_count": 0,
            "likes_count": 0,
            "comments_count": 0,
            "created_at": "2026-12-11T07:00:00+00:00",
        },
    ]
    repo = SupabaseRepository(fake)

    due = repo.list_due_scheduled_clips(now=now)
    assert [c["id"] for c in due] == ["c-due"]

    upcoming = repo.list_scheduled_timestamps(now=now)
    assert upcoming == ["2026-12-11T15:00:00+00:00"]

    published = repo.list_published_clips_for_analytics(limit=10)
    assert len(published) == 3

    top = repo.get_top_performing_clips(limit=2, min_views=1)
    assert [c["id"] for c in top] == ["c-top-2", "c-top-1"]

    updated = repo.update_clip_analytics(
        "c-zero",
        views_count=550,
        likes_count=40,
        comments_count=7,
        now=now,
    )
    assert updated["views_count"] == 550
    assert updated["likes_count"] == 40
    assert updated["comments_count"] == 7
    assert updated["last_synced_at"] == now.isoformat()


def test_get_negative_feedback_clips_combines_rejected_and_settled_low_views() -> None:
    fake = FakeSupabaseClient()
    now = datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc)
    fake.tables["clips"] = [
        {
            "id": "c-rej-1",
            "validation_status": "REJECTED",
            "hook_text": "Hook ditolak admin",
            "views_count": 0,
            "created_at": "2026-12-12T10:00:00+00:00",
            "last_synced_at": None,
        },
        {
            "id": "c-pub-young",
            "validation_status": "PUBLISHED",
            "hook_text": "Baru upload 1 hari lalu",
            "views_count": 50,
            "created_at": "2026-12-12T10:00:00+00:00",
            "last_synced_at": "2026-12-12T12:00:00+00:00",
        },
        {
            "id": "c-pub-unsynced",
            "validation_status": "PUBLISHED",
            "hook_text": "Belum sync analytics",
            "views_count": 0,
            "created_at": "2026-12-01T10:00:00+00:00",
            "last_synced_at": None,
        },
        {
            "id": "c-pub-low",
            "validation_status": "PUBLISHED",
            "hook_text": "Klise sepi views",
            "views_count": 420,
            "created_at": "2026-12-01T10:00:00+00:00",
            "last_synced_at": "2026-12-10T10:00:00+00:00",
        },
        {
            "id": "c-pub-top",
            "validation_status": "PUBLISHED",
            "hook_text": "Top viral clip",
            "views_count": 90000,
            "created_at": "2026-12-01T10:00:00+00:00",
            "last_synced_at": "2026-12-10T10:00:00+00:00",
        },
    ]
    repo = SupabaseRepository(fake)

    neg = repo.get_negative_feedback_clips(
        limit=3,
        min_age_days=7,
        exclude_ids=["c-pub-top"],
        now=now,
    )
    assert [c["id"] for c in neg] == ["c-rej-1", "c-pub-low"]


def test_insert_clip_persists_clean_key_and_subtitle_segments() -> None:
    fake = FakeSupabaseClient()
    repo = SupabaseRepository(fake)
    clip = CuratedClip(
        rank=1,
        start_time=10.0,
        end_time=45.0,
        virality_score=85,
        selection_rationale="Strong hook",
        hook_text="Hook",
        yt_title="Title",
        yt_description="Desc",
        tiktok_caption="TT",
        ig_caption="IG",
    )
    segments = [
        {"start": 0.1, "end": 1.0, "words": [{"word": "Halo", "start": 0.1, "end": 1.0}]}
    ]

    row = repo.insert_clip(
        queue_id="q-1",
        clip=clip,
        r2_object_key="clips/vid/clip_1.mp4",
        video_url="https://cdn.example.com/clips/vid/clip_1.mp4",
        clean_r2_object_key="clips/vid/clip_1_clean.mp4",
        subtitle_segments=segments,
    )
    assert row["clean_r2_object_key"] == "clips/vid/clip_1_clean.mp4"
    assert row["subtitle_segments"] == segments


def test_is_queue_paused_reads_app_settings() -> None:
    fake = FakeSupabaseClient()
    repo = SupabaseRepository(fake)

    assert repo.is_queue_paused() is False

    fake.tables["app_settings"].append({"key": "queue_paused", "value": {"paused": True}})
    assert repo.is_queue_paused() is True

    fake.tables["app_settings"][0]["value"] = {"paused": False}
    assert repo.is_queue_paused() is False

    fake.tables["app_settings"][0]["value"] = "unexpected"
    assert repo.is_queue_paused() is False


def test_mark_queue_skipped_updates_status_title_reason_and_excludes_from_claim() -> None:
    fake = FakeSupabaseClient()
    now = datetime(2026, 12, 28, 8, 0, tzinfo=timezone.utc)
    fake.tables["video_queue"] = [
        {
            "id": "q-skip",
            "youtube_url": "https://www.youtube.com/watch?v=4V8JesiPtEs",
            "youtube_video_id": "4V8JesiPtEs",
            "queue_order": 1,
            "status": "PROCESSING",
            "retry_count": 0,
            "title": None,
            "error_log": None,
            "processed_at": None,
        }
    ]
    repo = SupabaseRepository(fake)

    updated = repo.mark_queue_skipped(
        "q-skip",
        title="Bangun Sekolah Untuk Ratusan Anak di NTT",
        reason="Tidak ada clip dengan skor viralitas >= 70.",
        now=now,
    )
    assert updated["status"] == "SKIPPED"
    assert updated["title"] == "Bangun Sekolah Untuk Ratusan Anak di NTT"
    assert updated["error_log"] == "Tidak ada clip dengan skor viralitas >= 70."
    assert updated["processed_at"] == now.isoformat()
    assert repo.claim_next_queue_item(now=now) is None


def test_list_existing_video_ids_paginates_past_page_size() -> None:
    fake = FakeSupabaseClient()
    fake.tables["video_queue"] = [
        {
            "id": f"q-{i}",
            "youtube_url": f"https://www.youtube.com/watch?v=vid{i:04d}",
            "youtube_video_id": f"vid{i:04d}",
            "queue_order": i + 1,
            "status": "QUEUED" if i % 2 == 0 else "SKIPPED",
        }
        for i in range(1250)
    ]
    repo = SupabaseRepository(fake)

    ids = repo.list_existing_video_ids(page_size=500)
    assert len(ids) == 1250
    assert "vid0000" in ids
    assert "vid1249" in ids


def test_enqueue_videos_batch_chunks_and_preserves_order() -> None:
    fake = FakeSupabaseClient()
    repo = SupabaseRepository(fake)

    videos = [
        {
            "youtube_video_id": f"old{i:03d}",
            "youtube_url": f"https://www.youtube.com/watch?v=old{i:03d}",
            "title": f"Video {i}",
        }
        for i in range(5)
    ]
    inserted_count = repo.enqueue_videos_batch(videos, chunk_size=2)

    assert inserted_count == 5
    stored_ids = [row["youtube_video_id"] for row in fake.tables["video_queue"]]
    assert stored_ids == ["old000", "old001", "old002", "old003", "old004"]
    assert all(row["status"] == "QUEUED" for row in fake.tables["video_queue"])


def test_pick_next_queue_item_breaks_queue_order_ties_by_created_at() -> None:
    fake = FakeSupabaseClient()
    fake.tables["video_queue"] = [
        {
            "id": "q-newer",
            "youtube_url": "https://youtu.be/newer",
            "youtube_video_id": "newer",
            "queue_order": 1,
            "status": "QUEUED",
            "retry_count": 0,
            "created_at": "2026-12-28T15:21:01+00:00",
        },
        {
            "id": "q-older",
            "youtube_url": "https://youtu.be/older",
            "youtube_video_id": "older",
            "queue_order": 1,
            "status": "QUEUED",
            "retry_count": 0,
            "created_at": "2026-12-28T08:13:41+00:00",
        },
    ]
    repo = SupabaseRepository(fake)

    picked = repo.pick_next_queue_item()
    assert picked is not None
    assert picked["id"] == "q-older"


def test_get_and_save_tiktok_oauth_tokens_in_app_settings() -> None:
    fake = FakeSupabaseClient()
    fake.tables["app_settings"] = []
    repo = SupabaseRepository(fake)

    assert repo.get_tiktok_refresh_token() is None

    saved = repo.save_tiktok_oauth_tokens(
        refresh_token="rt-new-123",
        open_id="oid-42",
        scope="user.info.basic,video.upload",
        refresh_expires_in=31536000,
    )
    assert saved["refresh_token"] == "rt-new-123"
    assert repo.get_tiktok_refresh_token() == "rt-new-123"

    # Second save overwrites existing key
    repo.save_tiktok_oauth_tokens(refresh_token="rt-rotated-456")
    assert repo.get_tiktok_refresh_token() == "rt-rotated-456"
