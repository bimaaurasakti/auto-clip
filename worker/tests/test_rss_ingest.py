from unittest.mock import MagicMock

import httpx

from worker.config import Settings
from worker.rss_ingest import parse_youtube_rss_feed, run_rss_ingest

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


def test_parse_youtube_rss_feed_extracts_video_entries() -> None:
    entries = parse_youtube_rss_feed(SAMPLE_RSS_XML, max_entries=5)
    assert len(entries) == 2
    assert entries[0]["youtube_video_id"] == "dQw4w9WgXcQ"
    assert entries[0]["youtube_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert entries[0]["title"] == "Episode 101: AI Agents"


def test_run_rss_ingest_enqueues_videos_and_marks_channels_checked() -> None:
    settings = Settings(
        gemini_api_key=None,
        model_stage1="gemini-3.5-flash-lite",
        model_stage2="gemini-3.8-flash",
        model_stage3="gemini-4-hydrogen",
        retry_wait_sec=65,
        max_retries=3,
        cookies_path=None,
        work_dir=__import__("pathlib").Path("./tmp"),
        output_dir=__import__("pathlib").Path("./out"),
        supabase_url="https://demo.supabase.co",
        supabase_service_role_key="service-role",
    )

    repo = MagicMock()
    repo.list_active_monitored_channels.return_value = [
        {"id": "ch-row-1", "channel_id": "UC1234567890", "channel_name": "TechPod"}
    ]
    repo.enqueue_video.side_effect = lambda **kw: {"id": f"q-{kw['youtube_video_id']}", **kw}

    def handler(request: httpx.Request) -> httpx.Response:
        assert "channel_id=UC1234567890" in str(request.url)
        return httpx.Response(200, text=SAMPLE_RSS_XML)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    summary = run_rss_ingest(settings=settings, repo=repo, http_client=client, max_videos_per_channel=2)

    assert summary["channels_checked"] == 1
    assert summary["videos_enqueued"] == 2
    assert summary["errors"] == []
    assert repo.enqueue_video.call_count == 2
    repo.mark_channel_checked.assert_called_once_with("UC1234567890")
