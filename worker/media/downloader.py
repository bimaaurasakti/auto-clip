from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from worker.ai_pipeline.schemas import ChapterItem, VideoInputContext


class BotBlockError(RuntimeError):
    """Raised when YouTube blocks yt-dlp with bot-verification / 429 errors."""


class DownloadError(RuntimeError):
    """Raised when yt-dlp fails to fetch metadata or media."""


def extract_youtube_video_id(url: str) -> str:
    """Extract the YouTube video ID from watch, youtu.be, shorts, live, or embed URLs."""
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    if "youtu.be" in host:
        vid = parsed.path.strip("/").split("/")[0]
        if vid:
            return vid
    if "youtube.com" in host:
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            return qs["v"][0]
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) >= 2 and parts[0] in {"shorts", "live", "embed"}:
            return parts[1]
    raise ValueError(f"Could not extract YouTube video ID from URL: {url}")


def parse_vtt_to_text(vtt_content: str) -> str:
    """Convert WebVTT subtitle content into deduplicated timestamped text lines."""
    lines: list[str] = []
    current_ts = ""
    last_text = ""

    for raw in vtt_content.splitlines():
        line = raw.strip()
        if not line or line.startswith(("WEBVTT", "Kind:", "Language:", "NOTE")):
            continue
        ts_match = re.match(r"^(\d{2}:\d{2}:\d{2})\.\d+\s+-->", line)
        if ts_match:
            current_ts = ts_match.group(1)
            continue
        if re.match(r"^\d{2}:\d{2}\.\d+\s+-->", line):
            current_ts = "00:" + line.split(".")[0]
            continue
        cleaned = re.sub(r"<[^>]+>", "", line).strip()
        if cleaned and cleaned != last_text:
            prefix = f"[{current_ts}] " if current_ts else ""
            lines.append(f"{prefix}{cleaned}")
            last_text = cleaned
    return "\n".join(lines)


def _is_bot_block(stderr: str) -> bool:
    upper = stderr.upper()
    return "SIGN IN TO CONFIRM" in upper or "NOT A BOT" in upper or "HTTP ERROR 429" in upper


def _cookie_args(cookies_path: Path | None) -> list[str]:
    if cookies_path and cookies_path.exists():
        return ["--cookies", str(cookies_path)]
    return []


def fetch_video_context(
    youtube_url: str,
    *,
    cookies_path: Path | None = None,
    work_dir: Path = Path("./tmp_media"),
    run_cmd=subprocess.run,
) -> VideoInputContext:
    """Fetch video metadata and optional VTT transcript via yt-dlp without downloading video."""
    work_dir.mkdir(parents=True, exist_ok=True)
    video_id = extract_youtube_video_id(youtube_url)

    meta_cmd = [
        sys.executable, "-m", "yt_dlp",
        "--dump-json",
        "--no-playlist",
        "--skip-download",
        *_cookie_args(cookies_path),
        youtube_url,
    ]
    res = run_cmd(meta_cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        if _is_bot_block(res.stderr):
            raise BotBlockError(res.stderr.strip())
        raise DownloadError(f"yt-dlp metadata failed: {res.stderr.strip()}")

    info = json.loads(res.stdout.splitlines()[0])
    chapters = [
        ChapterItem(
            title=str(ch.get("title") or "Chapter"),
            start_time=float(ch.get("start_time") or 0.0),
            end_time=float(ch.get("end_time") or 0.0),
        )
        for ch in (info.get("chapters") or [])
        if float(ch.get("end_time") or 0.0) > float(ch.get("start_time") or 0.0)
    ]

    # Best-effort subtitle fetch (id, en)
    sub_prefix = work_dir / f"{video_id}_sub"
    sub_cmd = [
        sys.executable, "-m", "yt_dlp",
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs", "id,en",
        "--sub-format", "vtt",
        "-o", str(sub_prefix),
        *_cookie_args(cookies_path),
        youtube_url,
    ]
    run_cmd(sub_cmd, capture_output=True, text=True, check=False)

    transcript_text: str | None = None
    vtt_files = sorted(work_dir.glob(f"{video_id}_sub*.vtt"))
    if vtt_files:
        parsed = parse_vtt_to_text(vtt_files[0].read_text(encoding="utf-8", errors="ignore"))
        transcript_text = parsed or None
        for vf in vtt_files:
            vf.unlink(missing_ok=True)

    return VideoInputContext(
        youtube_url=youtube_url,
        youtube_video_id=video_id,
        title=str(info.get("title") or video_id),
        description=str(info.get("description") or ""),
        duration_seconds=float(info.get("duration") or 1.0),
        chapters=chapters,
        transcript_text=transcript_text,
    )


def download_clip_segment(
    youtube_url: str,
    start_sec: float,
    end_sec: float,
    output_dir: Path,
    *,
    padding_sec: float = 5.0,
    cookies_path: Path | None = None,
    run_cmd=subprocess.run,
) -> tuple[Path, float, float]:
    """Download segment [start-pad, end+pad] via yt-dlp, falling back to full video if needed."""
    output_dir.mkdir(parents=True, exist_ok=True)
    video_id = extract_youtube_video_id(youtube_url)
    buf_start = max(0.0, round(start_sec - padding_sec, 2))
    buf_end = round(end_sec + padding_sec, 2)

    seg_template = str(output_dir / f"{video_id}_seg_{int(buf_start)}_{int(buf_end)}.%(ext)s")
    fmt = "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]"

    seg_cmd = [
        sys.executable, "-m", "yt_dlp",
        "--no-playlist",
        "-f", fmt,
        "--merge-output-format", "mp4",
        "--download-sections", f"*{buf_start}-{buf_end}",
        "--force-keyframes-at-cuts",
        "-o", seg_template,
        *_cookie_args(cookies_path),
        youtube_url,
    ]
    res = run_cmd(seg_cmd, capture_output=True, text=True, check=False)
    if res.returncode == 0:
        matches = list(output_dir.glob(f"{video_id}_seg_{int(buf_start)}_{int(buf_end)}.*"))
        if matches:
            return matches[0], buf_start, buf_end
    elif _is_bot_block(res.stderr):
        raise BotBlockError(res.stderr.strip())

    # Fallback: full video <=1080p
    full_template = str(output_dir / f"{video_id}_full.%(ext)s")
    full_cmd = [
        sys.executable, "-m", "yt_dlp",
        "--no-playlist",
        "-f", fmt,
        "--merge-output-format", "mp4",
        "-o", full_template,
        *_cookie_args(cookies_path),
        youtube_url,
    ]
    res_full = run_cmd(full_cmd, capture_output=True, text=True, check=False)
    if res_full.returncode != 0:
        if _is_bot_block(res_full.stderr):
            raise BotBlockError(res_full.stderr.strip())
        raise DownloadError(f"yt-dlp download failed: {res_full.stderr.strip()}")

    matches = list(output_dir.glob(f"{video_id}_full.*"))
    if not matches:
        raise DownloadError("yt-dlp completed but output file was not found.")
    return matches[0], 0.0, end_sec
