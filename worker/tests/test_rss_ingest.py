import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx

from worker.config import Settings
from worker.rss_ingest import (
    build_channel_videos_url,
    fetch_channel_videos_flat,
    main as rss_main,
    needs_backfill,
    parse_youtube_rss_feed,
    run_rss_ingest,
)

SAMPLE_RSS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <title>Test Channel</title>
  <entry>
    <id>yt:video:dQw4w9WgXcQ</id>
    <yt:videoId>dQw4w9WgXcQ</yt:videoId>
    <title>Episode 101: AI Agents</title>
    <published>2026-12-11T01:00:00+00:00</published>
  </entry>
  <entry>
    <id>yt:video:9bZkp7q19f0</id>
    <yt:videoId>9bZkp7q19f0</yt:videoId>
    <title>Episode 100: Recap</title>
    <published>2026-12-10T01:00:00+00:00</published>
  </entry>
</feed>
"""


def _make_settings() -> Settings:
    return Settings(
        gemini_api_key=None,
        model_stage1="gemini-3.5-flash-lite",
        model_stage2="gemini-3.8-flash",
        model_stage3="gemini-4-hydrogen",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=Path("./tmp"),
        output_dir=Path("./out"),
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="service-role",
    )


def test_parse_youtube_rss_feed_extracts_video_entries() -> None:
    entries = parse_youtube_rss_feed(SAMPLE_RSS_XML, max_entries=5)
    assert len(entries) == 2
    assert entries[0]["youtube_video_id"] == "dQw4w9WgXcQ"
    assert entries[0]["youtube_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert entries[0]["title"] == "Episode 101: AI Agents"


def test_build_channel_videos_url_normalizes_to_videos_tab() -> None:
    assert (
        build_channel_videos_url("UC1234567890")
        == "https://www.youtube.com/channel/UC1234567890/videos"
    )
    assert (
        build_channel_videos_url("https://www.youtube.com/@TimothyRonald")
        == "https://www.youtube.com/@TimothyRonald/videos"
    )
    assert (
        build_channel_videos_url("https://www.youtube.com/@TimothyRonald/videos/")
        == "https://www.youtube.com/@TimothyRonald/videos"
    )
    assert (
        build_channel_videos_url("@TimothyRonald")
        == "https://www.youtube.com/@TimothyRonald/videos"
    )


def test_needs_backfill_conditions() -> None:
    rss = [
        {"youtube_video_id": "new2"},
        {"youtube_video_id": "new1"},
    ]
    # Never checked before
    assert needs_backfill({"last_checked_at": None}, rss, {"old1"}) is True
    # Empty queue
    assert needs_backfill({"last_checked_at": "2026-12-01T00:00:00Z"}, rss, set()) is True
    # Gap larger than RSS window (no overlap)
    assert needs_backfill({"last_checked_at": "2026-12-01T00:00:00Z"}, rss, {"old1"}) is True
    # Overlap exists -> fast RSS path
    assert needs_backfill({"last_checked_at": "2026-12-01T00:00:00Z"}, rss, {"new1", "old1"}) is False
    # Empty RSS after already checked -> do not trigger backfill blindly
    assert needs_backfill({"last_checked_at": "2026-12-01T00:00:00Z"}, [], {"old1"}) is False


def test_fetch_channel_videos_flat_reverses_to_oldest_first() -> None:
    fake_payload = {
        "entries": [
            {"id": "newest_vid", "title": "Newest"},
            {"id": "middle_vid", "title": "Middle"},
            {"id": None, "title": "Broken entry"},
            {"id": "oldest_vid", "title": "Oldest"},
        ]
    }
    mock_proc = MagicMock(returncode=0, stdout=json.dumps(fake_payload), stderr="")
    with patch("worker.rss_ingest.subprocess.run", return_value=mock_proc) as run_mock:
        videos = fetch_channel_videos_flat("UC1234567890")

    called_cmd = run_mock.call_args.args[0]
    assert "--flat-playlist" in called_cmd
    assert "--dump-single-json" in called_cmd
    assert "https://www.youtube.com/channel/UC1234567890/videos" in called_cmd
    assert [v["youtube_video_id"] for v in videos] == [
        "oldest_vid",
        "middle_vid",
        "newest_vid",
    ]
    assert videos[0]["youtube_url"] == "https://www.youtube.com/watch?v=oldest_vid"


def test_run_rss_ingest_auto_uses_fast_rss_oldest_first_when_overlap_exists() -> None:
    settings = _make_settings()
    repo = MagicMock()
    repo.list_active_monitored_channels.return_value = [
        {
            "id": "ch-row-1",
            "channel_id": "UC1234567890",
            "channel_name": "TechPod",
            "last_checked_at": "2026-12-10T00:00:00+00:00",
        }
    ]
    # Older video already exists, newer video is missing -> overlap exists
    repo.list_existing_video_ids.return_value = {"9bZkp7q19f0"}
    repo.enqueue_videos_batch.return_value = 1

    def handler(request: httpx.Request) -> httpx.Response:
        assert "channel_id=UC1234567890" in str(request.url)
        return httpx.Response(200, text=SAMPLE_RSS_XML)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    flat_fetcher = MagicMock()

    summary = run_rss_ingest(
        settings=settings,
        repo=repo,
        http_client=client,
        max_videos_per_channel=5,
        mode="auto",
        flat_fetcher=flat_fetcher,
    )

    assert summary["channels_checked"] == 1
    assert summary["channels_backfilled"] == 0
    assert summary["videos_enqueued"] == 1
    assert summary["errors"] == []
    flat_fetcher.assert_not_called()
    batch_arg = repo.enqueue_videos_batch.call_args.args[0]
    assert [v["youtube_video_id"] for v in batch_arg] == ["dQw4w9WgXcQ"]
    repo.mark_channel_checked.assert_called_once_with("UC1234567890")


def test_run_rss_ingest_rss_mode_reverses_entries_oldest_first() -> None:
    settings = _make_settings()
    repo = MagicMock()
    repo.list_active_monitored_channels.return_value = [
        {"id": "ch-row-1", "channel_id": "UC1234567890", "channel_name": "TechPod"}
    ]
    repo.list_existing_video_ids.return_value = set()
    repo.enqueue_videos_batch.return_value = 2

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=SAMPLE_RSS_XML)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    summary = run_rss_ingest(
        settings=settings,
        repo=repo,
        http_client=client,
        max_videos_per_channel=2,
        mode="rss",
    )

    assert summary["videos_enqueued"] == 2
    batch_arg = repo.enqueue_videos_batch.call_args.args[0]
    # 9bZkp7q19f0 (Dec 10) must be inserted BEFORE dQw4w9WgXcQ (Dec 11)
    assert [v["youtube_video_id"] for v in batch_arg] == ["9bZkp7q19f0", "dQw4w9WgXcQ"]


def test_run_rss_ingest_auto_triggers_backfill_when_channel_never_checked() -> None:
    settings = _make_settings()
    repo = MagicMock()
    repo.list_active_monitored_channels.return_value = [
        {
            "id": "ch-row-1",
            "channel_id": "UC1234567890",
            "channel_name": "Timothy Ronald",
            "last_checked_at": None,
        }
    ]
    repo.list_existing_video_ids.return_value = {"existing_1"}
    repo.enqueue_videos_batch.return_value = 2

    flat_fetcher = MagicMock(
        return_value=[
            {
                "youtube_video_id": "oldest_1",
                "youtube_url": "https://www.youtube.com/watch?v=oldest_1",
                "title": "First Video",
            },
            {
                "youtube_video_id": "existing_1",
                "youtube_url": "https://www.youtube.com/watch?v=existing_1",
                "title": "Already Queued",
            },
            {
                "youtube_video_id": "newest_1",
                "youtube_url": "https://www.youtube.com/watch?v=newest_1",
                "title": "Latest Video",
            },
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=SAMPLE_RSS_XML)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    summary = run_rss_ingest(
        settings=settings,
        repo=repo,
        http_client=client,
        mode="auto",
        flat_fetcher=flat_fetcher,
    )

    assert summary["channels_checked"] == 1
    assert summary["channels_backfilled"] == 1
    assert summary["videos_enqueued"] == 2
    flat_fetcher.assert_called_once_with("UC1234567890")
    batch_arg = repo.enqueue_videos_batch.call_args.args[0]
    assert [v["youtube_video_id"] for v in batch_arg] == ["oldest_1", "newest_1"]
    repo.mark_channel_checked.assert_called_once_with("UC1234567890")


def test_cli_dry_run_exports_txt_and_json_without_supabase(tmp_path: Path) -> None:
    txt_out = tmp_path / "links.txt"
    json_out = tmp_path / "links.json"
    fake_videos = [
        {
            "youtube_video_id": "v1",
            "youtube_url": "https://www.youtube.com/watch?v=v1",
            "title": "First",
        },
        {
            "youtube_video_id": "v2",
            "youtube_url": "https://www.youtube.com/watch?v=v2",
            "title": "Second",
        },
    ]

    with patch("worker.rss_ingest.fetch_channel_videos_flat", return_value=fake_videos):
        exit_code = rss_main(
            [
                "--mode",
                "backfill",
                "--channel-url",
                "https://www.youtube.com/@TimothyRonald/videos",
                "--dry-run",
                "--output-txt",
                str(txt_out),
                "--output-json",
                str(json_out),
            ]
        )

    assert exit_code == 0
    assert txt_out.read_text(encoding="utf-8").strip().splitlines() == [
        "https://www.youtube.com/watch?v=v1",
        "https://www.youtube.com/watch?v=v2",
    ]
    loaded = json.loads(json_out.read_text(encoding="utf-8"))
    assert [item["youtube_video_id"] for item in loaded] == ["v1", "v2"]
