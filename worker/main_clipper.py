from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Any
from google import genai

from worker.ai_pipeline.schemas import CuratedClip, StageResult, VideoInputContext
from worker.ai_pipeline.stage1_classify import run_stage1_classify
from worker.ai_pipeline.stage2_scan import run_stage2_scan
from worker.ai_pipeline.stage3_curate import (
    format_few_shot_examples,
    format_negative_examples,
    run_stage3_curate,
)
from worker.config import Settings, load_settings
from worker.media.cutter import (
    burn_subtitles_onto_clip,
    cut_and_crop_clip,
    extract_thumbnail_frame,
    resolve_cover_timestamp_ms,
)
from worker.media.downloader import (
    BotBlockError,
    download_clip_segment,
    extract_youtube_video_id,
    fetch_video_context,
)
from worker.media.face_tracker import analyze_clip_framing_best_effort
from worker.media.subtitle import (
    dicts_to_segments,
    generate_clip_subtitles_with_segments,
    segments_to_dicts,
    write_ass_from_segments,
)
from worker.media.subtitle_learning import (
    SubtitleMemory,
    apply_deterministic_rules,
    build_whisper_conditioning,
    memory_from_dicts,
    post_correct_with_gemini,
)
from worker.utils.r2_storage import (
    R2Storage,
    build_clip_object_key,
    build_clip_thumbnail_key,
)
from worker.utils.retry import RateLimitExhaustedError
from worker.utils.supabase_client import SupabaseRepository
from worker.utils.telegram_bot import send_clip_preview


def _run_pipeline_and_render(
    youtube_url: str,
    *,
    settings: Settings,
    genai_client: Any,
    stage_results: list[StageResult[Any]],
    fetch_context_fn=fetch_video_context,
    stage1_fn=run_stage1_classify,
    stage2_fn=run_stage2_scan,
    stage3_fn=run_stage3_curate,
    download_fn=download_clip_segment,
    cut_fn=cut_and_crop_clip,
    burn_fn=burn_subtitles_onto_clip,
    face_track_fn=analyze_clip_framing_best_effort,
    few_shot_examples: list[dict[str, Any]] | None = None,
    negative_examples: list[dict[str, Any]] | None = None,
    subtitle_memory_loader: Any = None,
) -> tuple[VideoInputContext, list[tuple[CuratedClip, Path, Path | None, list[dict[str, Any]]]], list[str], str | None]:
    """Run metadata fetch, 3-stage Gemini AI pipeline, and per-clip FFmpeg rendering."""
    settings.work_dir.mkdir(parents=True, exist_ok=True)
    settings.output_dir.mkdir(parents=True, exist_ok=True)

    ctx = fetch_context_fn(
        youtube_url,
        cookies_path=settings.cookies_path,
        work_dir=settings.work_dir,
    )
    s1 = stage1_fn(
        genai_client,
        ctx,
        model_name=settings.model_stage1,
        max_retries=settings.max_retries,
        base_wait_sec=settings.retry_wait_sec,
    )
    stage_results.append(s1)

    s2 = stage2_fn(
        genai_client,
        ctx,
        s1.data,
        model_name=settings.model_stage2,
        max_retries=settings.max_retries,
        base_wait_sec=settings.retry_wait_sec,
    )
    stage_results.append(s2)

    if not s2.data.candidates:
        reason = (s2.data.skip_reason or "").strip() or (
            "Dilewati: AI tidak menemukan momen berpotensi viral pada video ini."
        )
        return ctx, [], [], reason

    s3_kwargs: dict[str, Any] = {
        "model_name": settings.model_stage3,
        "max_retries": settings.max_retries,
        "base_wait_sec": settings.retry_wait_sec,
    }
    if few_shot_examples:
        s3_kwargs["few_shot_examples"] = few_shot_examples
    if negative_examples:
        s3_kwargs["negative_examples"] = negative_examples
    s3 = stage3_fn(
        genai_client,
        s1.data,
        s2.data,
        **s3_kwargs,
    )
    stage_results.append(s3)

    if not s3.data.clips:
        reason = (s3.data.skip_reason or "").strip() or (
            "Dilewati: AI tidak menemukan clip yang memenuhi standar kualitas viral."
        )
        return ctx, [], [], reason

    min_virality_score = int(getattr(settings, "min_virality_score", 70))
    eligible_clips = [c for c in s3.data.clips if c.virality_score >= min_virality_score]
    if not eligible_clips:
        max_score = max(c.virality_score for c in s3.data.clips)
        ai_note = (s3.data.skip_reason or "").strip()
        reason = (
            f"Dilewati: semua kandidat ({len(s3.data.clips)} clip) di bawah ambang "
            f"skor viralitas minimum (< {min_virality_score}; skor tertinggi {max_score})."
        )
        if ai_note:
            reason = f"{reason} {ai_note}"
        return ctx, [], [], reason

    video_out_dir = settings.output_dir / ctx.youtube_video_id
    video_out_dir.mkdir(parents=True, exist_ok=True)

    rendered_items: list[tuple[CuratedClip, Path, Path | None, list[dict[str, Any]]]] = []
    errors: list[str] = []

    subtitle_memory: SubtitleMemory | None = None
    hotwords: str | None = None
    initial_prompt: str | None = None
    if getattr(settings, "enable_subtitle_learning", True) and subtitle_memory_loader is not None:
        try:
            raw_mem = subtitle_memory_loader(getattr(ctx, "channel_id", None))
            subtitle_memory = raw_mem if isinstance(raw_mem, SubtitleMemory) else memory_from_dicts(raw_mem)
            hotwords, initial_prompt = build_whisper_conditioning(subtitle_memory)
        except Exception:  # noqa: BLE001
            subtitle_memory = None
            hotwords, initial_prompt = None, None

    clip_language = getattr(s1.data, "language", None) or None

    for clip in eligible_clips:
        seg_work_dir = settings.work_dir / f"{ctx.youtube_video_id}_clip_{clip.rank}"
        try:
            src_path, offset_start, _ = download_fn(
                youtube_url,
                clip.start_time,
                clip.end_time,
                seg_work_dir,
                cookies_path=settings.cookies_path,
            )
            out_path = video_out_dir / f"clip_{clip.rank}.mp4"
            clean_out_path = video_out_dir / f"clip_{clip.rank}_clean.mp4"
            sub_kwargs: dict[str, Any] = {
                "clip_start_sec": clip.start_time,
                "clip_end_sec": clip.end_time,
                "source_offset_sec": offset_start,
                "enabled": getattr(settings, "enable_subtitles", True),
                "model_size": getattr(settings, "whisper_model_size", "small"),
                "device": getattr(settings, "whisper_device", "cpu"),
                "compute_type": getattr(settings, "whisper_compute_type", "int8"),
                "style": getattr(settings, "subtitle_style", "viral"),
            }
            if clip_language:
                sub_kwargs["language"] = clip_language
            if initial_prompt:
                sub_kwargs["initial_prompt"] = initial_prompt
            if hotwords:
                sub_kwargs["hotwords"] = hotwords
            ass_path, raw_subtitle_segments = generate_clip_subtitles_with_segments(
                src_path,
                seg_work_dir,
                **sub_kwargs,
            )
            subtitle_segments = raw_subtitle_segments
            if subtitle_segments and subtitle_memory is not None and getattr(settings, "enable_subtitle_learning", True):
                parsed = dicts_to_segments(subtitle_segments)
                corrected = apply_deterministic_rules(parsed, subtitle_memory.rules)
                if getattr(settings, "enable_subtitle_llm_postcorrect", True):
                    corrected = post_correct_with_gemini(
                        genai_client,
                        corrected,
                        memory=subtitle_memory,
                        language=clip_language,
                        model_name=settings.model_stage1,
                    )
                if corrected != parsed:
                    subtitle_segments = segments_to_dicts(corrected)
                    updated_ass = write_ass_from_segments(
                        corrected,
                        seg_work_dir / "subtitles.ass",
                        style=getattr(settings, "subtitle_style", "viral"),
                    )
                    if updated_ass is not None:
                        ass_path = updated_ass
            framing_plan = face_track_fn(
                src_path,
                clip_start_sec=clip.start_time,
                clip_end_sec=clip.end_time,
                source_offset_sec=offset_start,
                enabled=getattr(settings, "enable_face_tracking", True),
                sample_fps=getattr(settings, "face_tracking_sample_fps", 2.0),
                analysis_width=getattr(settings, "face_tracking_analysis_width", 480),
            )
            cut_kwargs: dict[str, Any] = {
                "clip_start_sec": clip.start_time,
                "clip_end_sec": clip.end_time,
                "source_offset_sec": offset_start,
                "hook_text": clip.hook_text,
                "enable_hook_banner": getattr(settings, "enable_hook_banner", False),
                "enable_camera_zoom": getattr(settings, "enable_camera_zoom", True),
                "watermark_text": getattr(settings, "watermark_text", None),
                "ass_path": None,
            }
            if framing_plan is not None:
                cut_kwargs["framing_plan"] = framing_plan

            saved_clean_path: Path | None = None
            if ass_path is not None:
                cut_fn(src_path, clean_out_path, **cut_kwargs)
                burn_fn(clean_out_path, out_path, ass_path)
                saved_clean_path = clean_out_path
            else:
                cut_fn(src_path, out_path, **cut_kwargs)
            rendered_items.append((clip, out_path, saved_clean_path, subtitle_segments))
        except BotBlockError:
            raise
        except Exception as exc:  # noqa: BLE001
            errors.append(f"clip_rank_{clip.rank}: {exc}")
        finally:
            shutil.rmtree(seg_work_dir, ignore_errors=True)

    if not rendered_items:
        raise RuntimeError(f"All clips failed to render for {ctx.youtube_video_id}: {errors}")

    return ctx, rendered_items, errors, None


def _format_ai_usage(stage_results: list[StageResult[Any]]) -> list[dict[str, Any]]:
    return [
        {
            "stage": res.stage,
            "model": res.model_name,
            "prompt_tokens": res.prompt_tokens,
            "output_tokens": res.output_tokens,
        }
        for res in stage_results
    ]


def run_local_clipper(
    youtube_url: str,
    *,
    settings: Settings,
    genai_client: Any = None,
    fetch_context_fn=fetch_video_context,
    stage1_fn=run_stage1_classify,
    stage2_fn=run_stage2_scan,
    stage3_fn=run_stage3_curate,
    download_fn=download_clip_segment,
    cut_fn=cut_and_crop_clip,
    face_track_fn=analyze_clip_framing_best_effort,
    thumb_fn=extract_thumbnail_frame,
) -> dict[str, Any]:
    """Execute the Fase 1 end-to-end clipping pipeline locally for a single YouTube URL."""
    client = genai_client or genai.Client(api_key=settings.gemini_api_key)
    stage_results: list[StageResult[Any]] = []

    ctx, rendered_items, errors, skip_reason = _run_pipeline_and_render(
        youtube_url,
        settings=settings,
        genai_client=client,
        stage_results=stage_results,
        fetch_context_fn=fetch_context_fn,
        stage1_fn=stage1_fn,
        stage2_fn=stage2_fn,
        stage3_fn=stage3_fn,
        download_fn=download_fn,
        cut_fn=cut_fn,
        face_track_fn=face_track_fn,
    )

    video_out_dir = settings.output_dir / ctx.youtube_video_id
    video_out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = video_out_dir / "clips_manifest.json"
    summary: dict[str, Any] = {
        "status": "SKIPPED" if skip_reason else "COMPLETED",
        "youtube_video_id": ctx.youtube_video_id,
        "youtube_url": youtube_url,
        "title": ctx.title,
        "ai_usage": _format_ai_usage(stage_results),
        "rendered_clips": [
            {**clip.model_dump(), "file_path": str(out_path)}
            for clip, out_path, _clean_path, _segments in rendered_items
        ],
        "errors": errors,
        "manifest_path": str(manifest_path),
    }
    if skip_reason:
        summary["skip_reason"] = skip_reason
    manifest_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def run_cloud_clipper(
    *,
    settings: Settings,
    youtube_url: str | None = None,
    force: bool = False,
    repo: SupabaseRepository | None = None,
    storage: R2Storage | None = None,
    genai_client: Any = None,
    fetch_context_fn=fetch_video_context,
    stage1_fn=run_stage1_classify,
    stage2_fn=run_stage2_scan,
    stage3_fn=run_stage3_curate,
    download_fn=download_clip_segment,
    cut_fn=cut_and_crop_clip,
    face_track_fn=analyze_clip_framing_best_effort,
    thumb_fn=extract_thumbnail_frame,
) -> dict[str, Any]:
    """Execute the cloud worker: claim FIFO queue item, render clips, upload to R2, persist to Supabase."""
    sb_repo = repo or SupabaseRepository.from_settings(settings)
    r2_storage = storage or R2Storage.from_settings(settings)
    client = genai_client or genai.Client(api_key=settings.gemini_api_key)

    if not youtube_url and not force and hasattr(sb_repo, "is_queue_paused"):
        try:
            if sb_repo.is_queue_paused():
                return {
                    "status": "PAUSED",
                    "message": "Auto-clipping queue is currently paused.",
                }
        except Exception:  # noqa: BLE001
            pass

    if youtube_url:
        video_id = extract_youtube_video_id(youtube_url)
        enqueued = sb_repo.enqueue_video(youtube_url=youtube_url, youtube_video_id=video_id)
        queue_item = sb_repo.mark_queue_processing(enqueued["id"])
    else:
        queue_item = sb_repo.claim_next_queue_item()

    if not queue_item:
        return {"status": "IDLE", "message": "No eligible queued videos to process."}

    queue_id = queue_item["id"]
    target_url = queue_item["youtube_url"]
    current_retry_count = int(queue_item.get("retry_count") or 0)
    stage_results: list[StageResult[Any]] = []
    video_out_dir: Path | None = None

    few_shot_examples: list[dict[str, Any]] | None = None
    top_clip_ids: list[str] = []
    top_limit = getattr(settings, "few_shot_top_clips_limit", 5)
    if top_limit > 0 and hasattr(sb_repo, "get_top_performing_clips"):
        try:
            top_clips = sb_repo.get_top_performing_clips(limit=top_limit)
            top_clip_ids = [str(c["id"]) for c in top_clips if c.get("id")]
            formatted_examples = format_few_shot_examples(top_clips, max_examples=top_limit)
            few_shot_examples = formatted_examples or None
        except Exception:  # noqa: BLE001
            few_shot_examples = None

    negative_examples: list[dict[str, Any]] | None = None
    if top_limit > 0 and hasattr(sb_repo, "get_negative_feedback_clips"):
        try:
            neg_clips = sb_repo.get_negative_feedback_clips(limit=3, exclude_ids=top_clip_ids)
            formatted_neg = format_negative_examples(neg_clips, max_examples=3)
            negative_examples = formatted_neg or None
        except Exception:  # noqa: BLE001
            negative_examples = None

    try:
        ctx, rendered_items, errors, skip_reason = _run_pipeline_and_render(
            target_url,
            settings=settings,
            genai_client=client,
            stage_results=stage_results,
            fetch_context_fn=fetch_context_fn,
            stage1_fn=stage1_fn,
            stage2_fn=stage2_fn,
            stage3_fn=stage3_fn,
            download_fn=download_fn,
            cut_fn=cut_fn,
            face_track_fn=face_track_fn,
            few_shot_examples=few_shot_examples,
            negative_examples=negative_examples,
            subtitle_memory_loader=(
                (lambda ch_id: sb_repo.get_subtitle_memory(
                    ch_id,
                    few_shot_limit=getattr(settings, "subtitle_few_shot_limit", 10),
                ))
                if hasattr(sb_repo, "get_subtitle_memory")
                else None
            ),
        )
        video_out_dir = settings.output_dir / ctx.youtube_video_id

        sb_repo.insert_ai_logs_from_results(queue_id, stage_results, status="SUCCESS")

        if skip_reason is not None:
            sb_repo.mark_queue_skipped(queue_id, title=ctx.title, reason=skip_reason)
            return {
                "status": "SKIPPED",
                "queue_id": queue_id,
                "youtube_video_id": ctx.youtube_video_id,
                "title": ctx.title,
                "skip_reason": skip_reason,
                "ai_usage": _format_ai_usage(stage_results),
                "uploaded_clips": [],
                "errors": errors,
            }

        uploaded_clips: list[dict[str, Any]] = []
        for clip, out_path, clean_out_path, subtitle_segments in rendered_items:
            try:
                object_key = build_clip_object_key(ctx.youtube_video_id, clip.rank)
                upload_res = r2_storage.upload_mp4(out_path, object_key)
                clean_r2_key: str | None = None
                if clean_out_path is not None and clean_out_path.exists():
                    clean_key = build_clip_object_key(ctx.youtube_video_id, clip.rank, suffix="clean")
                    clean_upload = r2_storage.upload_mp4(clean_out_path, clean_key)
                    clean_r2_key = clean_upload.object_key

                cover_timestamp_ms = resolve_cover_timestamp_ms(
                    subtitle_segments,
                    clip_duration_sec=clip.end_time - clip.start_time,
                )
                thumbnail_url: str | None = None
                thumbnail_r2_key: str | None = None
                thumb_path = video_out_dir / f"clip_{clip.rank}_thumb.jpg"
                try:
                    thumb_fn(out_path, thumb_path, timestamp_ms=cover_timestamp_ms)
                    if thumb_path.exists():
                        thumb_key = build_clip_thumbnail_key(ctx.youtube_video_id, clip.rank)
                        thumb_upload = r2_storage.upload_jpeg(thumb_path, thumb_key)
                        thumbnail_url = thumb_upload.public_url
                        thumbnail_r2_key = thumb_upload.object_key
                except Exception as thumb_exc:  # noqa: BLE001
                    errors.append(f"thumbnail_rank_{clip.rank}: {thumb_exc}")
                finally:
                    thumb_path.unlink(missing_ok=True)

                clip_row = sb_repo.insert_clip(
                    queue_id=queue_id,
                    clip=clip,
                    r2_object_key=upload_res.object_key,
                    video_url=upload_res.public_url,
                    clean_r2_object_key=clean_r2_key,
                    thumbnail_url=thumbnail_url,
                    thumbnail_r2_object_key=thumbnail_r2_key,
                    cover_timestamp_ms=cover_timestamp_ms,
                    subtitle_segments=subtitle_segments,
                )
                uploaded_clips.append(clip_row)
                if getattr(settings, "has_telegram_config", False):
                    try:
                        send_clip_preview(
                            clip_row,
                            bot_token=settings.telegram_bot_token or "",
                            chat_id=settings.telegram_chat_id or "",
                        )
                    except Exception as tg_exc:  # noqa: BLE001
                        errors.append(f"telegram_rank_{clip.rank}: {tg_exc}")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"upload_rank_{clip.rank}: {exc}")
            finally:
                out_path.unlink(missing_ok=True)
                if clean_out_path is not None:
                    clean_out_path.unlink(missing_ok=True)

        if not uploaded_clips:
            error_msg = f"All clip uploads failed for {ctx.youtube_video_id}: {errors}"
            sb_repo.mark_queue_failed(queue_id, error_log=error_msg)
            return {
                "status": "FAILED",
                "queue_id": queue_id,
                "youtube_video_id": ctx.youtube_video_id,
                "error": error_msg,
            }

        combined_errors = "; ".join(errors) if errors else None
        sb_repo.mark_queue_completed(queue_id, title=ctx.title, error_log=combined_errors)
        return {
            "status": "COMPLETED",
            "queue_id": queue_id,
            "youtube_video_id": ctx.youtube_video_id,
            "title": ctx.title,
            "ai_usage": _format_ai_usage(stage_results),
            "uploaded_clips": uploaded_clips,
            "errors": errors,
        }

    except (BotBlockError, RateLimitExhaustedError) as exc:
        if stage_results:
            sb_repo.insert_ai_logs_from_results(queue_id, stage_results, status="PARTIAL")
        updated = sb_repo.mark_queue_retry_or_failed(
            queue_id,
            current_retry_count=current_retry_count,
            error_log=str(exc),
        )
        return {
            "status": updated["status"],
            "queue_id": queue_id,
            "error": str(exc),
        }

    except Exception as exc:  # noqa: BLE001
        if stage_results:
            sb_repo.insert_ai_logs_from_results(queue_id, stage_results, status="FAILED")
        sb_repo.mark_queue_failed(queue_id, error_log=str(exc))
        return {
            "status": "FAILED",
            "queue_id": queue_id,
            "error": str(exc),
        }

    finally:
        if video_out_dir is not None:
            shutil.rmtree(video_out_dir, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="AutoClip Worker Runner")
    parser.add_argument("--url", default=None, help="Public YouTube video URL (optional; omit to process Supabase queue)")
    parser.add_argument(
        "--cloud",
        action="store_true",
        help="Persist results to Cloudflare R2 and Supabase even when --url is specified",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Bypass global queue pause state (used for manual workflow_dispatch runs)",
    )
    args = parser.parse_args()

    use_cloud = args.cloud or not args.url
    settings = load_settings(require_gemini_key=True, require_cloud=use_cloud)

    if use_cloud:
        result = run_cloud_clipper(
            settings=settings,
            youtube_url=args.url,
            force=args.force,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if result.get("status") == "FAILED":
            sys.exit(1)
        return

    summary = run_local_clipper(args.url, settings=settings)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
