from __future__ import annotations

import json
import time
from collections.abc import Callable, Mapping, Sequence
from typing import Any
from google.genai import types

from worker.ai_pipeline.schemas import (
    Stage1Classification,
    Stage2Candidates,
    Stage3CuratedClips,
    StageResult,
)
from worker.utils.retry import call_with_retry


def format_few_shot_examples(
    clips: Sequence[Mapping[str, Any]],
    *,
    max_examples: int = 5,
) -> list[dict[str, Any]]:
    """Normalize and rank top-performing historical clips into compact few-shot examples."""
    cap = max(0, min(5, int(max_examples)))
    if cap == 0 or not clips:
        return []

    def _sort_key(item: Mapping[str, Any]) -> tuple[int, int]:
        views = int(item.get("views_count") if item.get("views_count") is not None else (item.get("views") or 0))
        likes = int(item.get("likes_count") or 0)
        comments = int(item.get("comments_count") or 0)
        return (views, likes + comments)

    ranked = sorted(clips, key=_sort_key, reverse=True)[:cap]
    formatted: list[dict[str, Any]] = []
    for clip in ranked:
        views = int(clip.get("views_count") if clip.get("views_count") is not None else (clip.get("views") or 0))
        likes = int(clip.get("likes_count") or 0)
        comments = int(clip.get("comments_count") or 0)

        entry: dict[str, Any] = {
            "hook_text": clip.get("hook_text"),
            "yt_title": clip.get("yt_title"),
            "tiktok_caption": clip.get("tiktok_caption"),
            "ig_caption": clip.get("ig_caption"),
            "views_count": views,
            "likes_count": likes,
            "comments_count": comments,
        }
        start_t = clip.get("start_time")
        end_t = clip.get("end_time")
        if start_t is not None and end_t is not None:
            try:
                dur = round(float(end_t) - float(start_t), 1)
                if dur > 0:
                    entry["duration_sec"] = dur
            except (TypeError, ValueError):
                pass
        if views > 0:
            entry["engagement_rate_pct"] = round(((likes + comments) / views) * 100.0, 2)
        formatted.append({k: v for k, v in entry.items() if v is not None})

    return formatted


def build_stage3_system_instruction(
    few_shot_examples: list[dict[str, Any]] | None = None,
) -> str:
    """Build Stage 3 system instruction with optional self-learning few-shot examples."""
    base = (
        "You are an elite viral short-form editor and multi-platform copywriter.\n"
        "Select the strongest 1 to 3 clips from Stage 2 candidates, refine exact timestamps "
        "(15-90s each, hook to payoff), and craft native copywriting:\n"
        "- yt_title: SEO keyword-rich, <= 100 chars, include #Shorts\n"
        "- tiktok_caption: short comment-baiting caption + 4-5 trending hashtags\n"
        "- ig_caption: informative caption with save/share CTA"
    )
    if not few_shot_examples:
        return base
    capped = few_shot_examples[:5]
    return (
        f"{base}\n\n"
        "High-Performing Historical Examples (Self-Learning Few-Shot Reference):\n"
        "Mirror the hook punchiness, pacing, and caption structure of these top-performing clips:\n"
        f"{json.dumps(capped, ensure_ascii=False, indent=2)}"
    )


def build_stage3_prompt(
    stage1: Stage1Classification,
    stage2: Stage2Candidates,
    few_shot_examples: list[dict[str, Any]] | None = None,
) -> str:
    """Build Stage 3 text-only curation and multi-platform copywriting prompt."""
    examples_block = (
        f"\nHigh-Performing Historical Examples:\n{json.dumps(few_shot_examples, ensure_ascii=False, indent=2)}\n"
        if few_shot_examples
        else ""
    )
    return (
        "You are an elite viral short-form editor and multi-platform copywriter.\n"
        "From the Stage 2 candidate moments JSON below, select the best 1 to 3 clips, "
        "refine exact start_time/end_time (15-90s each, hook to payoff), and write platform copy:\n"
        "- yt_title: SEO keyword-rich, <= 100 chars, include #Shorts\n"
        "- tiktok_caption: short comment-baiting caption + 4-5 trending hashtags\n"
        "- ig_caption: informative caption with save/share CTA\n"
        f"- Language must match Stage 1 language: '{stage1.language}'\n"
        f"{examples_block}\n"
        f"Stage 1 Context:\n{stage1.model_dump_json(indent=2)}\n\n"
        f"Stage 2 Candidates:\n{stage2.model_dump_json(indent=2)}\n"
    )


def run_stage3_curate(
    client: Any,
    stage1: Stage1Classification,
    stage2: Stage2Candidates,
    *,
    model_name: str = "gemini-4-hydrogen",
    few_shot_examples: list[dict[str, Any]] | None = None,
    max_retries: int = 3,
    base_wait_sec: int = 65,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> StageResult[Stage3CuratedClips]:
    """Run Stage 3 text-only curation and copywriting using Gemini 4 Hydrogen."""
    system_instruction = build_stage3_system_instruction(few_shot_examples)
    prompt = build_stage3_prompt(stage1, stage2, few_shot_examples=None)

    def _invoke():
        return client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
                response_mime_type="application/json",
                response_schema=Stage3CuratedClips,
                temperature=0.4,
            ),
        )

    response = call_with_retry(
        _invoke,
        max_retries=max_retries,
        base_wait_sec=base_wait_sec,
        sleep_fn=sleep_fn,
    )

    parsed = response.parsed
    if parsed is None:
        parsed = Stage3CuratedClips.model_validate_json(response.text)

    usage = getattr(response, "usage_metadata", None)
    return StageResult(
        data=parsed,
        model_name=model_name,
        stage="CURATE",
        prompt_tokens=getattr(usage, "prompt_token_count", 0) or 0,
        output_tokens=getattr(usage, "candidates_token_count", 0) or 0,
    )
