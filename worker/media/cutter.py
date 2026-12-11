from __future__ import annotations

import subprocess
import textwrap
from pathlib import Path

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
) -> str | None:
    """Build an FFmpeg drawtext filter for the opening 3-5 second hook banner."""
    if not hook_text or not hook_text.strip():
        return None
    clamped_duration = max(1.0, min(8.0, float(duration_sec)))
    wrapped = wrap_hook_text(hook_text)
    escaped = escape_ffmpeg_drawtext(wrapped)
    return (
        f"drawtext=text='{escaped}':"
        "fontcolor=white:fontsize=50:"
        "x=(w-text_w)/2:y=160:"
        "line_spacing=10:"
        "box=1:boxcolor=black@0.72:boxborderw=22:"
        f"enable='between(t,0,{clamped_duration:.2f})'"
    )


def build_watermark_filter(watermark_text: str | None) -> str | None:
    """Build a subtle top-right watermark drawtext filter."""
    if not watermark_text or not watermark_text.strip():
        return None
    escaped = escape_ffmpeg_drawtext(watermark_text.strip())
    return (
        f"drawtext=text='{escaped}':"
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
) -> str:
    """Assemble the complete 9:16 crop + hook banner + watermark + ASS subtitle chain."""
    filters = [crop_filter or build_vertical_crop_filter()]

    hook_filter = build_hook_banner_filter(hook_text, duration_sec=hook_duration_sec)
    if hook_filter:
        filters.append(hook_filter)

    watermark_filter = build_watermark_filter(watermark_text)
    if watermark_filter:
        filters.append(watermark_filter)

    if ass_path is not None:
        filters.append(f"ass='{escape_ffmpeg_filter_path(ass_path)}'")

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
    watermark_text: str | None = None,
    ass_path: Path | None = None,
    framing_plan: FramingPlan | None = None,
    run_cmd=subprocess.run,
) -> Path:
    """Trim [clip_start_sec, clip_end_sec] relative to source_offset_sec and encode 9:16 MP4."""
    duration = clip_end_sec - clip_start_sec
    if duration <= 0:
        raise ValueError("clip_end_sec must be greater than clip_start_sec")

    seek_sec = max(0.0, clip_start_sec - source_offset_sec)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    filter_args: list[str]
    if framing_plan is not None and framing_plan.mode == "split_screen":
        hook_f = build_hook_banner_filter(hook_text, duration_sec=hook_duration_sec)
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
            hook_text=hook_text,
            hook_duration_sec=hook_duration_sec,
            watermark_text=watermark_text,
            ass_path=ass_path,
            crop_filter=crop_filter,
        )
        filter_args = ["-vf", vf_chain]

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
