from __future__ import annotations

import os
import subprocess
import textwrap
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from worker.media.face_tracker import (
    FramingPlan,
    build_single_speaker_crop_filter,
    build_split_screen_filter_complex,
)


class MediaRenderError(RuntimeError):
    """Raised when FFmpeg fails to trim or crop a clip."""


def build_vertical_crop_filter() -> str:
    """Center-crop landscape inputs to 9:16 and scale cleanly to 1080x1920."""
    return (
        "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':"
        "'(iw-min(iw,ih*9/16))/2':'(ih-min(ih,iw*16/9))/2',"
        "scale=1080:1920:flags=lanczos,setsar=1"
    )


def escape_ffmpeg_drawtext(text: str) -> str:
    """Escape text for FFmpeg drawtext filter parameters."""
    return (
        text.replace("\\", r"\\")
        .replace(":", r"\:")
        .replace("'", r"\'")
        .replace("%", r"\%")
        .replace(",", r"\,")
    )


def escape_ffmpeg_filter_path(path: Path) -> str:
    """Escape a filesystem path for FFmpeg filter arguments like ass='...'."""
    posix = path.as_posix()
    return posix.replace(":", r"\:").replace("'", r"\'")


_UNSET_FONT = object()


def _resolve_drawtext_fontfile() -> Path | None:
    """Resolve a system TrueType font on Windows so FFmpeg drawtext avoids fontconfig."""
    if os.name != "nt":
        return None
    for candidate in (
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("C:/Windows/Fonts/segoeui.ttf"),
        Path("C:/Windows/Fonts/calibri.ttf"),
    ):
        if candidate.exists():
            return candidate
    return None


def wrap_hook_text(text: str, *, max_chars_per_line: int = 24, max_lines: int = 3) -> str:
    """Wrap hook banner text cleanly for 1080px vertical video."""
    lines = textwrap.wrap(text.strip(), width=max_chars_per_line)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = lines[-1][: max(1, max_chars_per_line - 3)].rstrip() + "..."
    return "\n".join(lines)


def build_hook_banner_filter(
    hook_text: str | None,
    *,
    duration_sec: float = 4.0,
    fontfile: Path | None | object = _UNSET_FONT,
) -> str | None:
    """Build newline-safe FFmpeg drawtext filters for the opening hook banner.

    Renders one drawtext filter per wrapped line (never embedding literal '\\n')
    to avoid FFmpeg 6.1+ / HarfBuzz rendering U+000A as tofu boxes (□) on Linux.
    """
    if not hook_text or not hook_text.strip():
        return None
    clamped_duration = max(1.0, min(8.0, float(duration_sec)))
    lines = [line.strip() for line in wrap_hook_text(hook_text).splitlines() if line.strip()]
    if not lines:
        return None

    resolved_font = _resolve_drawtext_fontfile() if fontfile is _UNSET_FONT else fontfile
    font_opt = (
        f"fontfile='{escape_ffmpeg_filter_path(resolved_font)}':"
        if isinstance(resolved_font, Path)
        else ""
    )

    base_y = 160
    line_step = 68
    filters: list[str] = []
    for idx, line in enumerate(lines):
        escaped = escape_ffmpeg_drawtext(line)
        y_pos = base_y + (idx * line_step)
        filters.append(
            f"drawtext=text='{escaped}':"
            f"{font_opt}"
            "fontcolor=white:fontsize=50:"
            f"x=(w-text_w)/2:y={y_pos}:"
            "box=1:boxcolor=black@0.72:boxborderw=18:"
            f"enable='between(t,0,{clamped_duration:.2f})'"
        )
    return ",".join(filters)


def build_push_in_zoom_filter(
    duration_sec: float,
    *,
    max_zoom: float = 1.08,
    fps: int = 30,
) -> str | None:
    """Build a smooth continuous push-in zoom (1.00x -> max_zoom) with climax acceleration."""
    dur = float(duration_sec)
    zoom_delta = max(0.0, float(max_zoom) - 1.0)
    if dur <= 0.5 or zoom_delta <= 0.001:
        return None
    total_frames = max(1.0, dur * fps)
    z_expr = f"min({max_zoom:.3f},1+{zoom_delta:.4f}*pow(min(on/{total_frames:.1f},1),1.3))"
    return (
        f"fps={fps},"
        "scale=1620:2880:flags=bilinear,"
        f"zoompan=z='{z_expr}':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps={fps},"
        "setsar=1"
    )


def build_fade_filter(
    duration_sec: float,
    *,
    fade_in_sec: float = 0.45,
    fade_out_sec: float = 0.55,
) -> str | None:
    """Build smooth opening fade-in and closing fade-out transitions."""
    dur = float(duration_sec)
    if dur <= 0.5:
        return None
    parts: list[str] = []
    fi = max(0.0, min(fade_in_sec, dur * 0.25))
    fo = max(0.0, min(fade_out_sec, dur * 0.25))
    if fi > 0:
        parts.append(f"fade=t=in:st=0:d={fi:.2f}")
    if fo > 0 and dur > fo:
        fade_out_start = max(0.0, dur - fo)
        parts.append(f"fade=t=out:st={fade_out_start:.2f}:d={fo:.2f}")
    return ",".join(parts) if parts else None


def build_watermark_filter(
    watermark_text: str | None,
    *,
    fontfile: Path | None | object = _UNSET_FONT,
) -> str | None:
    """Build a subtle top-right watermark drawtext filter."""
    if not watermark_text or not watermark_text.strip():
        return None
    escaped = escape_ffmpeg_drawtext(watermark_text.strip())
    resolved_font = _resolve_drawtext_fontfile() if fontfile is _UNSET_FONT else fontfile
    font_opt = (
        f"fontfile='{escape_ffmpeg_filter_path(resolved_font)}':"
        if isinstance(resolved_font, Path)
        else ""
    )
    return (
        f"drawtext=text='{escaped}':"
        f"{font_opt}"
        "fontcolor=white@0.48:fontsize=28:"
        "x=w-tw-40:y=60:"
        "shadowcolor=black@0.45:shadowx=1:shadowy=1"
    )


def build_render_filter_chain(
    *,
    hook_text: str | None = None,
    hook_duration_sec: float = 4.0,
    watermark_text: str | None = None,
    ass_path: Path | None = None,
    crop_filter: str | None = None,
    clip_duration_sec: float | None = None,
    enable_camera_zoom: bool = False,
    enable_fade: bool = False,
) -> str:
    """Assemble the complete 9:16 crop + optional zoom + overlays + ASS + fade chain."""
    filters = [crop_filter or build_vertical_crop_filter()]

    if enable_camera_zoom and clip_duration_sec is not None:
        zoom_filter = build_push_in_zoom_filter(clip_duration_sec)
        if zoom_filter:
            filters.append(zoom_filter)

    hook_filter = build_hook_banner_filter(hook_text, duration_sec=hook_duration_sec)
    if hook_filter:
        filters.append(hook_filter)

    watermark_filter = build_watermark_filter(watermark_text)
    if watermark_filter:
        filters.append(watermark_filter)

    if ass_path is not None:
        filters.append(f"ass='{escape_ffmpeg_filter_path(ass_path)}'")

    if enable_fade and clip_duration_sec is not None:
        fade_filter = build_fade_filter(clip_duration_sec)
        if fade_filter:
            filters.append(fade_filter)

    return ",".join(filters)


def cut_and_crop_clip(
    source_path: Path,
    output_path: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    hook_text: str | None = None,
    hook_duration_sec: float = 4.0,
    enable_hook_banner: bool = True,
    watermark_text: str | None = None,
    ass_path: Path | None = None,
    framing_plan: FramingPlan | None = None,
    enable_camera_zoom: bool = False,
    enable_fade: bool = True,
    run_cmd=subprocess.run,
) -> Path:
    """Trim [clip_start_sec, clip_end_sec] relative to source_offset_sec and encode 9:16 MP4."""
    duration = clip_end_sec - clip_start_sec
    if duration <= 0:
        raise ValueError("clip_end_sec must be greater than clip_start_sec")

    seek_sec = max(0.0, clip_start_sec - source_offset_sec)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    effective_hook_text = hook_text if enable_hook_banner else None

    filter_args: list[str]
    audio_filter_args: list[str] = []
    if framing_plan is not None and framing_plan.mode == "split_screen":
        hook_f = build_hook_banner_filter(effective_hook_text, duration_sec=hook_duration_sec)
        wm_f = build_watermark_filter(watermark_text)
        ass_f = f"ass='{escape_ffmpeg_filter_path(ass_path)}'" if ass_path is not None else None
        fc = build_split_screen_filter_complex(
            framing_plan,
            hook_filter=hook_f,
            watermark_filter=wm_f,
            ass_filter=ass_f,
        )
        filter_args = ["-filter_complex", fc, "-map", "[vout]", "-map", "0:a?"]
    else:
        crop_filter = (
            build_single_speaker_crop_filter(framing_plan)
            if framing_plan is not None and framing_plan.mode == "single_speaker"
            else None
        )
        vf_chain = build_render_filter_chain(
            hook_text=effective_hook_text,
            hook_duration_sec=hook_duration_sec,
            watermark_text=watermark_text,
            ass_path=ass_path,
            crop_filter=crop_filter,
            clip_duration_sec=duration,
            enable_camera_zoom=enable_camera_zoom,
            enable_fade=enable_fade,
        )
        filter_args = ["-vf", vf_chain]
        if enable_camera_zoom:
            audio_filter_args = ["-af", "aresample=async=1"]

    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{seek_sec:.3f}",
        "-i",
        str(source_path),
        "-t",
        f"{duration:.3f}",
        *filter_args,
        *audio_filter_args,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    res = run_cmd(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not output_path.exists():
        raise MediaRenderError(f"FFmpeg render failed: {res.stderr.strip()}")
    return output_path


def burn_subtitles_onto_clip(
    clean_clip_path: Path,
    output_path: Path,
    ass_path: Path,
    *,
    run_cmd=subprocess.run,
) -> Path:
    """Burn an .ass subtitle file onto a pre-rendered 9:16 clean clip without re-encoding audio."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    escaped_ass = escape_ffmpeg_filter_path(ass_path)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(clean_clip_path),
        "-vf",
        f"ass='{escaped_ass}'",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    res = run_cmd(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not output_path.exists():
        raise MediaRenderError(f"FFmpeg subtitle burn failed: {res.stderr.strip()}")
    return output_path


def resolve_cover_timestamp_ms(
    subtitle_segments: Sequence[dict[str, Any]] | None,
    *,
    min_sec: float = 0.75,
    fallback_sec: float = 1.0,
    clip_duration_sec: float | None = None,
) -> int:
    """Pick the first subtitle timestamp after fade-in (>= min_sec), falling back to fallback_sec."""
    chosen_sec: float | None = None
    if subtitle_segments:
        for seg in subtitle_segments:
            words = seg.get("words") if isinstance(seg, dict) else None
            if isinstance(words, list) and words:
                for w in words:
                    if not isinstance(w, dict):
                        continue
                    try:
                        w_start = float(w.get("start", 0.0))
                    except (TypeError, ValueError):
                        continue
                    if w_start >= min_sec:
                        chosen_sec = w_start
                        break
                if chosen_sec is not None:
                    break
            if isinstance(seg, dict):
                try:
                    seg_start = float(seg.get("start", 0.0))
                except (TypeError, ValueError):
                    continue
                if seg_start >= min_sec:
                    chosen_sec = seg_start
                    break

    if chosen_sec is None:
        chosen_sec = fallback_sec

    ts_ms = max(0, int(round(chosen_sec * 1000)))
    if clip_duration_sec is not None:
        max_ms = max(0, int(round(float(clip_duration_sec) * 1000)) - 100)
        ts_ms = min(ts_ms, max_ms)
    return ts_ms


def probe_media_duration_sec(
    media_path: Path,
    *,
    run_cmd=subprocess.run,
) -> float | None:
    """Return media duration in seconds via ffprobe, or None if probing fails."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(media_path),
    ]
    try:
        res = run_cmd(cmd, capture_output=True, text=True, check=False)
    except OSError:
        return None
    if res.returncode != 0:
        return None
    raw = (res.stdout or "").strip()
    if not raw:
        return None
    try:
        duration = float(raw)
    except ValueError:
        return None
    return duration if duration > 0 else None


def extract_thumbnail_frame(
    video_path: Path,
    output_path: Path,
    *,
    timestamp_ms: int = 1000,
    run_cmd=subprocess.run,
) -> Path:
    """Extract a single JPEG cover frame from a rendered MP4 at timestamp_ms."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    seek_sec = max(0.0, float(timestamp_ms) / 1000.0)
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{seek_sec:.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-q:v",
        "2",
        str(output_path),
    ]
    res = run_cmd(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not output_path.exists():
        raise MediaRenderError(f"FFmpeg thumbnail extract failed: {res.stderr.strip()}")
    return output_path
