from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable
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


def _is_cookies_invalid(stderr: str) -> bool:
    upper = stderr.upper()
    return "COOKIES ARE NO LONGER VALID" in upper or "ROTATED IN THE BROWSER" in upper


def _is_http_403(stderr: str) -> bool:
    upper = stderr.upper()
    return "HTTP ERROR 403" in upper or "403: FORBIDDEN" in upper


def _cookie_args(cookies_path: Path | None) -> list[str]:
    if cookies_path and cookies_path.exists():
        return ["--cookies", str(cookies_path)]
    return []


def _proxy_args(proxy_url: str | None) -> list[str]:
    resolved = (proxy_url if proxy_url is not None else os.getenv("YT_DLP_PROXY", "")).strip()
    if resolved:
        return ["--proxy", resolved]
    return []


def _pot_args(pot_base_url: str | None = None) -> list[str]:
    resolved = (pot_base_url if pot_base_url is not None else os.getenv("YT_DLP_POT_BASE_URL", "")).strip()
    if resolved:
        return ["--extractor-args", f"youtubepot-bgutilhttp:base_url={resolved}"]
    return []


def _build_bot_block_message(stderr: str, *, cookies_used: bool, cookies_invalid: bool) -> str:
    base = stderr.strip()
    if cookies_invalid:
        return (
            "YouTube cookies in YOUTUBE_COOKIES_TXT are invalid or rotated, and fallback retry "
            "without cookies was blocked by YouTube anti-bot verification. "
            "Refresh YOUTUBE_COOKIES_TXT using an Incognito browser window (close without logging out) "
            "or configure YT_DLP_PROXY.\n"
            f"Original yt-dlp stderr:\n{base}"
        )
    if not cookies_used:
        return (
            "YouTube blocked unauthenticated yt-dlp access from this runner IP. "
            "Configure YOUTUBE_COOKIES_TXT (exported from an Incognito window) or YT_DLP_PROXY.\n"
            f"Original yt-dlp stderr:\n{base}"
        )
    return base


def _run_yt_dlp_with_cookie_fallback(
    build_cmd: Callable[[list[str], list[str]], list[str]],
    *,
    cookies_path: Path | None,
    proxy_url: str | None,
    pot_base_url: str | None = None,
    run_cmd: Callable[..., Any],
) -> tuple[Any, bool, bool]:
    """Run yt-dlp and retry once without cookies if YouTube reports rotated/invalid cookies."""
    cookie_args = _cookie_args(cookies_path)
    base_extra = [*_proxy_args(proxy_url), *_pot_args(pot_base_url)]
    res = run_cmd(build_cmd(cookie_args, base_extra), capture_output=True, text=True, check=False)

    cookies_used = bool(cookie_args)
    cookies_invalid = cookies_used and _is_cookies_invalid(res.stderr or "")
    if res.returncode != 0 and cookies_invalid:
        print(
            "[downloader] Warning: YouTube cookies are invalid or rotated; retrying without --cookies.",
            file=sys.stderr,
        )
        retry_extra = [*base_extra, "--extractor-args", "youtube:player_client=android_vr,web"]
        res = run_cmd(build_cmd([], retry_extra), capture_output=True, text=True, check=False)
    elif res.returncode != 0 and _is_http_403(res.stderr or ""):
        print(
            "[downloader] Warning: yt-dlp received HTTP 403; retrying with player_client=android_vr,tv,web.",
            file=sys.stderr,
        )
        retry_extra = [*base_extra, "--extractor-args", "youtube:player_client=android_vr,tv,web"]
        res = run_cmd(build_cmd(cookie_args, retry_extra), capture_output=True, text=True, check=False)
    elif res.returncode != 0 and _is_bot_block(res.stderr or ""):
        print(
            "[downloader] Warning: yt-dlp hit YouTube bot-block/429; retrying with player_client=android_vr,tv,web.",
            file=sys.stderr,
        )
        retry_extra = [*base_extra, "--extractor-args", "youtube:player_client=android_vr,tv,web"]
        res = run_cmd(build_cmd(cookie_args, retry_extra), capture_output=True, text=True, check=False)

    return res, cookies_used, cookies_invalid


def fetch_video_context(
    youtube_url: str,
    *,
    cookies_path: Path | None = None,
    work_dir: Path = Path("./tmp_media"),
    proxy_url: str | None = None,
    run_cmd=subprocess.run,
) -> VideoInputContext:
    """Fetch video metadata and optional VTT transcript via yt-dlp without downloading video."""
    work_dir.mkdir(parents=True, exist_ok=True)
    video_id = extract_youtube_video_id(youtube_url)

    def build_meta_cmd(c_args: list[str], extra_args: list[str]) -> list[str]:
        return [
            sys.executable, "-m", "yt_dlp",
            "--dump-json",
            "--no-playlist",
            "--skip-download",
            *c_args,
            *extra_args,
            youtube_url,
        ]

    res, cookies_used, cookies_invalid = _run_yt_dlp_with_cookie_fallback(
        build_meta_cmd,
        cookies_path=cookies_path,
        proxy_url=proxy_url,
        run_cmd=run_cmd,
    )
    if res.returncode != 0:
        if _is_bot_block(res.stderr):
            raise BotBlockError(
                _build_bot_block_message(
                    res.stderr,
                    cookies_used=cookies_used,
                    cookies_invalid=cookies_invalid,
                )
            )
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
    sub_cookie_args = [] if cookies_invalid else _cookie_args(cookies_path)
    sub_cmd = [
        sys.executable, "-m", "yt_dlp",
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs", "id,en",
        "--sub-format", "vtt",
        "-o", str(sub_prefix),
        *sub_cookie_args,
        *_proxy_args(proxy_url),
        *_pot_args(),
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
        channel_id=(str(info["channel_id"]).strip() if info.get("channel_id") else None),
        channel_name=(str(info.get("channel") or info.get("uploader") or "").strip() or None),
    )


def download_clip_segment(
    youtube_url: str,
    start_sec: float,
    end_sec: float,
    output_dir: Path,
    *,
    padding_sec: float = 5.0,
    cookies_path: Path | None = None,
    proxy_url: str | None = None,
    run_cmd=subprocess.run,
) -> tuple[Path, float, float]:
    """Download segment [start-pad, end+pad] via yt-dlp, falling back to full video if needed."""
    output_dir.mkdir(parents=True, exist_ok=True)
    video_id = extract_youtube_video_id(youtube_url)
    buf_start = max(0.0, round(start_sec - padding_sec, 2))
    buf_end = round(end_sec + padding_sec, 2)

    seg_template = str(output_dir / f"{video_id}_seg_{int(buf_start)}_{int(buf_end)}.%(ext)s")
    fmt = "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]"

    def build_seg_cmd(c_args: list[str], extra_args: list[str]) -> list[str]:
        return [
            sys.executable, "-m", "yt_dlp",
            "--no-playlist",
            "-f", fmt,
            "--merge-output-format", "mp4",
            "--download-sections", f"*{buf_start}-{buf_end}",
            "--force-keyframes-at-cuts",
            "-o", seg_template,
            *c_args,
            *extra_args,
            youtube_url,
        ]

    res, cookies_used, cookies_invalid = _run_yt_dlp_with_cookie_fallback(
        build_seg_cmd,
        cookies_path=cookies_path,
        proxy_url=proxy_url,
        run_cmd=run_cmd,
    )
    if res.returncode == 0:
        matches = list(output_dir.glob(f"{video_id}_seg_{int(buf_start)}_{int(buf_end)}.*"))
        if matches:
            return matches[0], buf_start, buf_end
    elif _is_bot_block(res.stderr):
        raise BotBlockError(
            _build_bot_block_message(
                res.stderr,
                cookies_used=cookies_used,
                cookies_invalid=cookies_invalid,
            )
        )
    else:
        detail = (res.stderr or "").strip()
        print(
            f"[downloader] Warning: segment download failed ({detail or f'exit {res.returncode}'}); "
            "falling back to full video download.",
            file=sys.stderr,
        )

    # Fallback: full video <=1080p
    full_template = str(output_dir / f"{video_id}_full.%(ext)s")

    def build_full_cmd(c_args: list[str], extra_args: list[str]) -> list[str]:
        return [
            sys.executable, "-m", "yt_dlp",
            "--no-playlist",
            "-f", fmt,
            "--merge-output-format", "mp4",
            "-o", full_template,
            *c_args,
            *extra_args,
            youtube_url,
        ]

    res_full, full_cookies_used, full_cookies_invalid = _run_yt_dlp_with_cookie_fallback(
        build_full_cmd,
        cookies_path=None if cookies_invalid else cookies_path,
        proxy_url=proxy_url,
        run_cmd=run_cmd,
    )
    if res_full.returncode != 0:
        if _is_bot_block(res_full.stderr):
            raise BotBlockError(
                _build_bot_block_message(
                    res_full.stderr,
                    cookies_used=cookies_used or full_cookies_used,
                    cookies_invalid=cookies_invalid or full_cookies_invalid,
                )
            )
        raise DownloadError(f"yt-dlp download failed: {res_full.stderr.strip()}")

    matches = list(output_dir.glob(f"{video_id}_full.*"))
    if not matches:
        raise DownloadError("yt-dlp completed but output file was not found.")
    return matches[0], 0.0, end_sec
