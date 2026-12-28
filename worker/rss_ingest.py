from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
import json
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any
import xml.etree.ElementTree as ET

import httpx

from worker.config import Settings, load_settings
from worker.publishers.models import http_client_scope
from worker.utils.supabase_client import SupabaseRepository

ATOM_NS = "http://www.w3.org/2005/Atom"
YT_NS = "http://www.youtube.com/xml/schemas/2015"


def build_channel_videos_url(channel_url_or_id: str) -> str:
    """Normalize a YouTube channel ID, @handle, or URL to its /videos tab URL."""
    raw = channel_url_or_id.strip().rstrip("/")
    if not raw:
        raise ValueError("Channel ID or URL is required.")

    if raw.startswith("http://") or raw.startswith("https://"):
        base = raw
    elif raw.startswith("@"):
        base = f"https://www.youtube.com/{raw}"
    elif raw.startswith("UC"):
        base = f"https://www.youtube.com/channel/{raw}"
    else:
        base = f"https://www.youtube.com/channel/{raw}"

    if base.endswith("/videos"):
        return base
    return f"{base}/videos"


def parse_youtube_rss_feed(xml_text: str, *, max_entries: int = 15) -> list[dict[str, str]]:
    """Parse YouTube channel Atom RSS XML into canonical video entries (newest first)."""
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
    max_entries: int = 15,
    http_client: httpx.Client | None = None,
) -> list[dict[str, str]]:
    """Fetch and parse a YouTube channel's public RSS feed."""
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id.strip()}"
    with http_client_scope(http_client, timeout=15.0) as client:
        resp = client.get(url)
        resp.raise_for_status()
        return parse_youtube_rss_feed(resp.text, max_entries=max_entries)


def _resolve_yt_dlp_command() -> list[str]:
    yt_dlp_bin = shutil.which("yt-dlp")
    if yt_dlp_bin:
        return [yt_dlp_bin]
    return [sys.executable, "-m", "yt_dlp"]


def fetch_channel_videos_flat(
    channel_url_or_id: str,
    *,
    timeout: int = 180,
) -> list[dict[str, str]]:
    """Fetch all videos from a channel's /videos tab via yt-dlp, ordered oldest -> newest."""
    videos_url = build_channel_videos_url(channel_url_or_id)
    cmd = [
        *_resolve_yt_dlp_command(),
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        videos_url,
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=timeout,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"yt-dlp failed for {videos_url}: {err_msg or f'exit {proc.returncode}'}")

    payload = json.loads(proc.stdout or "{}")
    raw_entries = payload.get("entries") or []
    videos: list[dict[str, str]] = []
    seen: set[str] = set()
    for entry in reversed(raw_entries):
        if not isinstance(entry, dict):
            continue
        video_id = str(entry.get("id") or "").strip()
        if not video_id or video_id in seen:
            continue
        seen.add(video_id)
        videos.append(
            {
                "youtube_video_id": video_id,
                "youtube_url": f"https://www.youtube.com/watch?v={video_id}",
                "title": str(entry.get("title") or "").strip(),
            }
        )
    return videos


def needs_backfill(
    channel: dict[str, Any],
    rss_entries: Sequence[dict[str, str]],
    existing_ids: set[str],
) -> bool:
    """Return True when a channel should run a full yt-dlp /videos backfill."""
    if not channel.get("last_checked_at"):
        return True
    if not existing_ids:
        return True
    if rss_entries and not any(item["youtube_video_id"] in existing_ids for item in rss_entries):
        return True
    return False


def _filter_new_videos(
    videos: Sequence[dict[str, str]],
    existing_ids: set[str],
) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    for item in videos:
        vid = item["youtube_video_id"]
        if vid in existing_ids:
            continue
        existing_ids.add(vid)
        result.append(item)
    return result


def run_rss_ingest(
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    http_client: httpx.Client | None = None,
    max_videos_per_channel: int = 15,
    mode: str = "auto",
    flat_fetcher: Callable[[str], list[dict[str, str]]] | None = None,
) -> dict[str, Any]:
    """Sync active monitored_channels via RSS and auto-backfill /videos oldest -> newest."""
    if mode not in {"auto", "rss", "backfill"}:
        raise ValueError(f"Unsupported mode: {mode}")

    sb_repo = repo or SupabaseRepository.from_settings(settings)
    channels = sb_repo.list_active_monitored_channels()
    existing_ids = sb_repo.list_existing_video_ids()
    fetcher = flat_fetcher or fetch_channel_videos_flat

    channels_checked = 0
    channels_backfilled = 0
    videos_enqueued = 0
    errors: list[str] = []

    for ch in channels:
        channel_id = str(ch.get("channel_id") or "").strip()
        if not channel_id:
            continue
        try:
            should_backfill = mode == "backfill"
            ordered_candidates: list[dict[str, str]] = []

            if mode in {"auto", "rss"}:
                rss_entries = fetch_channel_feed(
                    channel_id,
                    max_entries=max_videos_per_channel,
                    http_client=http_client,
                )
                if mode == "auto" and needs_backfill(ch, rss_entries, existing_ids):
                    should_backfill = True
                else:
                    ordered_candidates = list(reversed(rss_entries))

            if should_backfill:
                ordered_candidates = fetcher(channel_id)
                channels_backfilled += 1

            to_insert = _filter_new_videos(ordered_candidates, existing_ids)
            if to_insert:
                videos_enqueued += sb_repo.enqueue_videos_batch(to_insert)

            sb_repo.mark_channel_checked(channel_id)
            channels_checked += 1
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{channel_id}: {exc}")

    return {
        "status": "COMPLETED",
        "mode": mode,
        "channels_checked": channels_checked,
        "channels_backfilled": channels_backfilled,
        "videos_enqueued": videos_enqueued,
        "errors": errors,
    }


def _write_export_files(
    videos: Sequence[dict[str, str]],
    *,
    output_txt: str | None = None,
    output_json: str | None = None,
) -> None:
    if output_txt:
        txt_path = Path(output_txt)
        txt_path.parent.mkdir(parents=True, exist_ok=True)
        txt_path.write_text(
            "\n".join(item["youtube_url"] for item in videos) + ("\n" if videos else ""),
            encoding="utf-8",
        )
    if output_json:
        json_path = Path(output_json)
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(
            json.dumps(list(videos), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AutoClip YouTube Channel Sync & Backfill")
    parser.add_argument("--mode", choices=["auto", "rss", "backfill"], default="auto")
    parser.add_argument("--max-per-channel", type=int, default=15)
    parser.add_argument("--channel-url", type=str, default=None)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--output-txt", type=str, default=None)
    parser.add_argument("--output-json", type=str, default=None)
    args = parser.parse_args(argv)

    if args.channel_url:
        videos = fetch_channel_videos_flat(args.channel_url)
        _write_export_files(videos, output_txt=args.output_txt, output_json=args.output_json)
        result = {
            "status": "DRY_RUN" if args.dry_run else "EXPORTED",
            "channel": build_channel_videos_url(args.channel_url),
            "videos_found": len(videos),
            "first_video": videos[0] if videos else None,
            "last_video": videos[-1] if videos else None,
            "output_txt": args.output_txt,
            "output_json": args.output_json,
        }
        print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
        return 0

    settings = load_settings(require_gemini_key=False, require_cloud=False)
    if not settings.has_supabase_config:
        raise ValueError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for RSS ingest.")

    result = run_rss_ingest(
        settings=settings,
        max_videos_per_channel=max(1, args.max_per_channel),
        mode=args.mode,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
