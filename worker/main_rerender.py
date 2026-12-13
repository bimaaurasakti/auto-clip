from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any

from worker.config import Settings, load_settings
from worker.media.cutter import cut_and_crop_clip
from worker.media.downloader import download_clip_segment
from worker.media.face_tracker import analyze_clip_framing_best_effort
from worker.media.subtitle import generate_clip_subtitles_best_effort, transcribe_to_ass
from worker.utils.r2_storage import R2Storage
from worker.utils.supabase_client import SupabaseRepository


def run_rerender_clip(
    clip_id: str,
    *,
    settings: Settings,
    repo: SupabaseRepository | None = None,
    storage: R2Storage | None = None,
    download_fn=download_clip_segment,
    cut_fn=cut_and_crop_clip,
    subtitle_fn=transcribe_to_ass,
    face_track_fn=analyze_clip_framing_best_effort,
) -> dict[str, Any]:
    """Re-trim and re-render an existing clip without calling Gemini AI."""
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

    settings.work_dir.mkdir(parents=True, exist_ok=True)
    settings.output_dir.mkdir(parents=True, exist_ok=True)

    seg_work_dir = settings.work_dir / f"rerender_{clip_id[:8]}_{int(time.time())}"
    out_dir = settings.output_dir / youtube_video_id
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"retrim_{clip_id[:8]}.mp4"

    try:
        src_path, offset_start, _ = download_fn(
            youtube_url,
            start_time,
            end_time,
            seg_work_dir,
            cookies_path=settings.cookies_path,
        )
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
            style=getattr(settings, "subtitle_style", "viral"),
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
            "ass_path": ass_path,
        }
        if framing_plan is not None:
            cut_kwargs["framing_plan"] = framing_plan
        cut_fn(src_path, out_path, **cut_kwargs)

        new_object_key = f"clips/{youtube_video_id}/retrim_{clip_id[:8]}_{int(time.time())}.mp4"
        upload_res = r2_storage.upload_mp4(out_path, new_object_key)

        updated = sb_repo.update_clip(
            clip_id,
            {
                "r2_object_key": upload_res.object_key,
                "video_url": upload_res.public_url,
            },
        )

        if old_object_key and old_object_key != upload_res.object_key:
            try:
                r2_storage.delete_object(old_object_key)
            except Exception as exc:  # noqa: BLE001
                print(f"[rerender] Warning: failed to delete old R2 key '{old_object_key}': {exc}", file=sys.stderr)

        return {
            "status": "RERENDERED",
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
    args = parser.parse_args(argv)

    settings = load_settings(require_gemini_key=False, require_cloud=True)
    result = run_rerender_clip(args.clip_id, settings=settings)
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
