from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path
from typing import Any

from worker.config import Settings, load_settings
from worker.media.cutter import (
    burn_subtitles_onto_clip,
    cut_and_crop_clip,
    extract_thumbnail_frame,
    probe_media_duration_sec,
    resolve_cover_timestamp_ms,
)
from worker.media.downloader import download_clip_segment
from worker.media.face_tracker import analyze_clip_framing_best_effort
from worker.media.subtitle import (
    dicts_to_segments,
    generate_clip_subtitles_with_segments,
    segments_to_dicts,
    transcribe_to_ass,
    write_ass_from_segments,
)
from worker.media.subtitle_learning import (
    SubtitleMemory,
    apply_deterministic_rules,
    build_whisper_conditioning,
    memory_from_dicts,
    preserve_edited_words_on_retrim,
)
from worker.utils.r2_storage import R2Storage
from worker.utils.supabase_client import SupabaseRepository


def _resolve_cookies_path(settings_cookies_path: Path | None, work_dir: Path) -> Path | None:
    """Resolve cookies path from Settings or materialize YOUTUBE_COOKIES_TXT into work_dir."""
    if settings_cookies_path is not None and settings_cookies_path.exists():
        return settings_cookies_path
    raw_cookies = os.environ.get("YOUTUBE_COOKIES_TXT", "")
    if not raw_cookies.strip():
        return settings_cookies_path
    work_dir.mkdir(parents=True, exist_ok=True)
    cookies_file = work_dir / "yt_cookies.txt"
    normalized = raw_cookies.replace("\r\n", "\n").replace("\r", "")
    if not normalized.endswith("\n"):
        normalized += "\n"
    cookies_file.write_text(normalized, encoding="utf-8")
    return cookies_file


def run_rerender_clip(
    clip_id: str,
    *,
    mode: str = "auto",
    settings: Settings,
    repo: SupabaseRepository | None = None,
    storage: R2Storage | None = None,
    download_fn=download_clip_segment,
    cut_fn=cut_and_crop_clip,
    burn_fn=burn_subtitles_onto_clip,
    subtitle_fn=transcribe_to_ass,
    face_track_fn=analyze_clip_framing_best_effort,
    thumb_fn=extract_thumbnail_frame,
    probe_duration_fn=probe_media_duration_sec,
    subtitle_memory_loader: Any = None,
    prev_start_time: float | None = None,
) -> dict[str, Any]:
    """Re-trim or re-burn subtitles on an existing clip without calling Gemini AI."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    r2_storage = storage or R2Storage.from_settings(settings)

    clip = sb_repo.get_clip(clip_id)
    if not clip:
        raise ValueError(f"Clip '{clip_id}' not found.")

    queue_id = str(clip.get("queue_id") or "")
    queue_item = sb_repo.get_queue_item(queue_id)
    if not queue_item:
        raise ValueError(f"Queue item '{queue_id}' for clip '{clip_id}' not found.")

    youtube_url = str(queue_item["youtube_url"])
    youtube_video_id = str(queue_item["youtube_video_id"])
    start_time = float(clip["start_time"])
    end_time = float(clip["end_time"])
    hook_text = clip.get("hook_text")
    old_object_key = str(clip.get("r2_object_key") or "").strip()
    old_clean_key = str(clip.get("clean_r2_object_key") or "").strip()
    old_thumbnail_key = str(clip.get("thumbnail_r2_object_key") or "").strip()
    raw_segments = clip.get("subtitle_segments") or []
    normalized_mode = (mode or "auto").strip().lower()
    if normalized_mode not in {"auto", "subtitle_only", "full"}:
        raise ValueError(f"Unsupported rerender mode '{mode}'.")

    settings.work_dir.mkdir(parents=True, exist_ok=True)
    settings.output_dir.mkdir(parents=True, exist_ok=True)

    seg_work_dir = settings.work_dir / f"rerender_{clip_id[:8]}_{int(time.time())}"
    out_dir = settings.output_dir / youtube_video_id
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"retrim_{clip_id[:8]}.mp4"
    subtitle_style = getattr(settings, "subtitle_style", "viral")

    try:
        use_fast_path = (
            normalized_mode in {"auto", "subtitle_only"}
            and bool(old_clean_key)
            and isinstance(raw_segments, list)
            and len(raw_segments) > 0
        )

        update_payload: dict[str, Any] = {}
        effective_mode: str | None = None

        if use_fast_path:
            clean_local = seg_work_dir / "clean.mp4"
            r2_storage.download_mp4(old_clean_key, clean_local)
            can_use_fast_path = True
            if normalized_mode == "auto":
                expected_duration = max(0.0, end_time - start_time)
                actual_duration = probe_duration_fn(clean_local)
                if actual_duration is None or abs(actual_duration - expected_duration) > 0.5:
                    print(
                        "[rerender] Clean clip duration mismatch "
                        f"(actual={actual_duration}, expected={expected_duration:.2f}s); "
                        "falling back to full rerender.",
                        file=sys.stderr,
                    )
                    can_use_fast_path = False

            if can_use_fast_path:
                parsed_segments = dicts_to_segments(raw_segments)
                ass_path = write_ass_from_segments(
                    parsed_segments,
                    seg_work_dir / "subtitles.ass",
                    style=subtitle_style,
                )
                if ass_path is not None:
                    burn_fn(clean_local, out_path, ass_path)
                else:
                    shutil.copy2(clean_local, out_path)
                effective_mode = "subtitle_only"

        if effective_mode is None:
            effective_cookies_path = _resolve_cookies_path(settings.cookies_path, seg_work_dir)
            src_path, offset_start, _ = download_fn(
                youtube_url,
                start_time,
                end_time,
                seg_work_dir,
                cookies_path=effective_cookies_path,
            )

            subtitle_memory: SubtitleMemory | None = None
            hotwords: str | None = None
            initial_prompt: str | None = None
            if getattr(settings, "enable_subtitle_learning", True):
                loader = subtitle_memory_loader
                if loader is None and hasattr(sb_repo, "get_subtitle_memory"):
                    loader = lambda ch_id: sb_repo.get_subtitle_memory(ch_id)
                if loader is not None:
                    try:
                        raw_mem = loader(queue_item.get("channel_id"))
                        subtitle_memory = (
                            raw_mem if isinstance(raw_mem, SubtitleMemory) else memory_from_dicts(raw_mem)
                        )
                        hotwords, initial_prompt = build_whisper_conditioning(subtitle_memory)
                    except Exception as mem_exc:  # noqa: BLE001
                        print(
                            f"[rerender] Warning: failed to load subtitle memory: {mem_exc}",
                            file=sys.stderr,
                        )
                        subtitle_memory = None
                        hotwords, initial_prompt = None, None

            segments_dicts: list[dict[str, Any]] = []
            ass_path: Path | None = None
            if normalized_mode == "subtitle_only" and isinstance(raw_segments, list) and len(raw_segments) > 0:
                parsed_segments = dicts_to_segments(raw_segments)
                ass_path = write_ass_from_segments(
                    parsed_segments,
                    seg_work_dir / "subtitles.ass",
                    style=subtitle_style,
                )
            elif subtitle_fn is transcribe_to_ass:
                sub_kwargs: dict[str, Any] = {
                    "clip_start_sec": start_time,
                    "clip_end_sec": end_time,
                    "source_offset_sec": offset_start,
                    "enabled": getattr(settings, "enable_subtitles", True),
                    "model_size": getattr(settings, "whisper_model_size", "small"),
                    "device": getattr(settings, "whisper_device", "cpu"),
                    "compute_type": getattr(settings, "whisper_compute_type", "int8"),
                    "style": subtitle_style,
                }
                if initial_prompt:
                    sub_kwargs["initial_prompt"] = initial_prompt
                if hotwords:
                    sub_kwargs["hotwords"] = hotwords
                ass_path, segments_dicts = generate_clip_subtitles_with_segments(
                    src_path,
                    seg_work_dir,
                    **sub_kwargs,
                )
                if segments_dicts:
                    parsed_new = dicts_to_segments(segments_dicts)
                    corrected = parsed_new
                    if subtitle_memory is not None and getattr(settings, "enable_subtitle_learning", True):
                        corrected = apply_deterministic_rules(corrected, subtitle_memory.rules)
                    if (
                        int(clip.get("subtitle_edit_count") or 0) > 0
                        and isinstance(raw_segments, list)
                        and len(raw_segments) > 0
                    ):
                        start_delta = (
                            (float(prev_start_time) - start_time)
                            if prev_start_time is not None
                            else 0.0
                        )
                        corrected = preserve_edited_words_on_retrim(
                            dicts_to_segments(raw_segments),
                            corrected,
                            start_delta_sec=start_delta,
                        )
                    if corrected != parsed_new:
                        segments_dicts = segments_to_dicts(corrected)
                        updated_ass = write_ass_from_segments(
                            corrected,
                            seg_work_dir / "subtitles.ass",
                            style=subtitle_style,
                        )
                        if updated_ass is not None:
                            ass_path = updated_ass
            else:
                from worker.media.subtitle import generate_clip_subtitles_best_effort

                ass_path = generate_clip_subtitles_best_effort(
                    src_path,
                    seg_work_dir,
                    clip_start_sec=start_time,
                    clip_end_sec=end_time,
                    source_offset_sec=offset_start,
                    enabled=getattr(settings, "enable_subtitles", True),
                    model_size=getattr(settings, "whisper_model_size", "small"),
                    device=getattr(settings, "whisper_device", "cpu"),
                    compute_type=getattr(settings, "whisper_compute_type", "int8"),
                    style=subtitle_style,
                    subtitle_fn=subtitle_fn,
                )

            framing_plan = face_track_fn(
                src_path,
                clip_start_sec=start_time,
                clip_end_sec=end_time,
                source_offset_sec=offset_start,
                enabled=getattr(settings, "enable_face_tracking", True),
                sample_fps=getattr(settings, "face_tracking_sample_fps", 2.0),
                analysis_width=getattr(settings, "face_tracking_analysis_width", 480),
            )
            cut_kwargs: dict[str, Any] = {
                "clip_start_sec": start_time,
                "clip_end_sec": end_time,
                "source_offset_sec": offset_start,
                "hook_text": hook_text,
                "enable_hook_banner": getattr(settings, "enable_hook_banner", False),
                "enable_camera_zoom": getattr(settings, "enable_camera_zoom", True),
                "watermark_text": getattr(settings, "watermark_text", None),
                "ass_path": None if ass_path is not None else None,
            }
            if framing_plan is not None:
                cut_kwargs["framing_plan"] = framing_plan

            if ass_path is not None and burn_fn is not None:
                clean_local = seg_work_dir / "clean.mp4"
                cut_fn(src_path, clean_local, **cut_kwargs)
                clean_key = f"clips/{youtube_video_id}/clean_{clip_id[:8]}_{int(time.time())}.mp4"
                clean_upload = r2_storage.upload_mp4(clean_local, clean_key)
                update_payload["clean_r2_object_key"] = clean_upload.object_key
                burn_fn(clean_local, out_path, ass_path)
            else:
                cut_kwargs["ass_path"] = ass_path
                cut_fn(src_path, out_path, **cut_kwargs)

            if segments_dicts:
                update_payload["subtitle_segments"] = segments_dicts
            effective_mode = "full"

        prefix = "sub" if effective_mode == "subtitle_only" else "retrim"
        render_ts = int(time.time())
        new_object_key = f"clips/{youtube_video_id}/{prefix}_{clip_id[:8]}_{render_ts}.mp4"
        upload_res = r2_storage.upload_mp4(out_path, new_object_key)
        update_payload["r2_object_key"] = upload_res.object_key
        update_payload["video_url"] = upload_res.public_url

        effective_segments = update_payload.get("subtitle_segments")
        if effective_segments is None:
            effective_segments = raw_segments if isinstance(raw_segments, list) else []
        cover_timestamp_ms = resolve_cover_timestamp_ms(
            effective_segments,
            clip_duration_sec=max(0.0, end_time - start_time),
        )
        update_payload["cover_timestamp_ms"] = cover_timestamp_ms

        thumb_path = out_dir / f"{prefix}_{clip_id[:8]}_thumb.jpg"
        try:
            thumb_fn(out_path, thumb_path, timestamp_ms=cover_timestamp_ms)
            if thumb_path.exists():
                thumb_key = f"clips/{youtube_video_id}/{prefix}_{clip_id[:8]}_{render_ts}_thumb.jpg"
                thumb_upload = r2_storage.upload_jpeg(thumb_path, thumb_key)
                update_payload["thumbnail_url"] = thumb_upload.public_url
                update_payload["thumbnail_r2_object_key"] = thumb_upload.object_key
        except Exception as thumb_exc:  # noqa: BLE001
            print(f"[rerender] Warning: failed to generate thumbnail: {thumb_exc}", file=sys.stderr)
        finally:
            thumb_path.unlink(missing_ok=True)

        updated = sb_repo.update_clip(clip_id, update_payload)

        if old_object_key and old_object_key != upload_res.object_key:
            try:
                r2_storage.delete_object(old_object_key)
            except Exception as exc:  # noqa: BLE001
                print(f"[rerender] Warning: failed to delete old R2 key '{old_object_key}': {exc}", file=sys.stderr)

        new_clean_key = update_payload.get("clean_r2_object_key")
        if new_clean_key and old_clean_key and old_clean_key != new_clean_key:
            try:
                r2_storage.delete_object(old_clean_key)
            except Exception as exc:  # noqa: BLE001
                print(f"[rerender] Warning: failed to delete old clean R2 key '{old_clean_key}': {exc}", file=sys.stderr)

        new_thumb_key = update_payload.get("thumbnail_r2_object_key")
        if new_thumb_key and old_thumbnail_key and old_thumbnail_key != new_thumb_key:
            try:
                r2_storage.delete_object(old_thumbnail_key)
            except Exception as exc:  # noqa: BLE001
                print(f"[rerender] Warning: failed to delete old thumbnail R2 key '{old_thumbnail_key}': {exc}", file=sys.stderr)

        return {
            "status": "RERENDERED",
            "mode": effective_mode,
            "clip_id": clip_id,
            "r2_object_key": upload_res.object_key,
            "video_url": upload_res.public_url,
            "clip": updated,
        }
    finally:
        shutil.rmtree(seg_work_dir, ignore_errors=True)
        out_path.unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AutoClip Re-Trim / Rerender Worker (No AI)")
    parser.add_argument("--clip-id", required=True, help="UUID of the clip row in Supabase clips table")
    parser.add_argument(
        "--mode",
        default="auto",
        choices=["auto", "subtitle_only", "full"],
        help="Rerender mode: auto (fast-path if clean clip exists), subtitle_only, or full",
    )
    parser.add_argument(
        "--prev-start-time",
        type=float,
        default=None,
        help="Previous clip start_time in seconds (used to preserve edited subtitles on re-trim)",
    )
    args = parser.parse_args(argv)

    settings = load_settings(require_gemini_key=False, require_cloud=True)
    result = run_rerender_clip(
        args.clip_id,
        mode=args.mode,
        prev_start_time=args.prev_start_time,
        settings=settings,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
