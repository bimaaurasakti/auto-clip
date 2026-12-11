from __future__ import annotations

import argparse
import json
import xml.etree.ElementTree as ET
from typing import Any

import httpx

from worker.config import Settings, load_settings
from worker.publishers.models import http_client_scope
from worker.utils.supabase_client import SupabaseRepository

ATOM_NS = "http://www.w3.org/2005/Atom"
YT_NS = "http://www.youtube.com/xml/schemas/2015"


def parse_youtube_rss_feed(xml_text: str, *, max_entries: int = 5) -> list[dict[str, str]]:
    """Parse YouTube channel Atom RSS XML into canonical video entries."""
    root = ET.fromstring(xml_text)
    entries: list[dict[str, str]] = []

    for entry in root.findall(f"{{{ATOM_NS}}}entry"):
        video_id_el = entry.find(f"{{{YT_NS}}}videoId")
        title_el = entry.find(f"{{{ATOM_NS}}}title")
        published_el = entry.find(f"{{{ATOM_NS}}}published")

        video_id = (video_id_el.text or "").strip() if video_id_el is not None else ""
        if not video_id:
            continue

        entries.append(
            {
                "youtube_video_id": video_id,
                "youtube_url": f"https://www.youtube.com/watch?v={video_id}",
                "title": (title_el.text or "").strip() if title_el is not None else "",
                "published": (published_el.text or "").strip() if published_el is not None else "",
            }
        )
        if len(entries) >= max_entries:
            break

    return entries


def fetch_channel_feed(
    channel_id: str,
    *,
    max_entries: int = 5,
    http_client: httpx.Client | None = None,
) -> list[dict[str, str]]:
    """Fetch and parse a YouTube channel's public RSS feed."""
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id.strip()}"
    with http_client_scope(http_client, timeout=15.0) as client:
        resp = client.get(url)
        resp.raise_for_status()
        return parse_youtube_rss_feed(resp.text, max_entries=max_entries)


def run_rss_ingest(
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    http_client: httpx.Client | None = None,
    max_videos_per_channel: int = 3,
) -> dict[str, Any]:
    """Poll active monitored_channels via YouTube RSS and enqueue new videos."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    channels = sb_repo.list_active_monitored_channels()

    channels_checked = 0
    videos_enqueued = 0
    errors: list[str] = []

    for ch in channels:
        channel_id = str(ch.get("channel_id") or "").strip()
        if not channel_id:
            continue
        try:
            entries = fetch_channel_feed(
                channel_id,
                max_entries=max_videos_per_channel,
                http_client=http_client,
            )
            for item in entries:
                sb_repo.enqueue_video(
                    youtube_url=item["youtube_url"],
                    youtube_video_id=item["youtube_video_id"],
                    title=item["title"] or None,
                )
                videos_enqueued += 1

            sb_repo.mark_channel_checked(channel_id)
            channels_checked += 1
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{channel_id}: {exc}")

    return {
        "status": "COMPLETED",
        "channels_checked": channels_checked,
        "videos_enqueued": videos_enqueued,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AutoClip YouTube RSS Channel Ingestor")
    parser.add_argument("--max-per-channel", type=int, default=3)
    args = parser.parse_args(argv)

    settings = load_settings(require_gemini_key=False, require_cloud=False)
    if not settings.has_supabase_config:
        raise ValueError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for RSS ingest.")

    result = run_rss_ingest(settings=settings, max_videos_per_channel=max(1, args.max_per_channel))
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
