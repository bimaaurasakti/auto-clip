from __future__ import annotations

import json
import statistics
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


def format_negative_examples(
    clips: Sequence[Mapping[str, Any]],
    *,
    max_examples: int = 3,
) -> list[dict[str, Any]]:
    """Normalize rejected or low-performing clips into compact anti-examples for Stage 3."""
    cap = max(0, min(5, int(max_examples)))
    if cap == 0 or not clips:
        return []

    formatted: list[dict[str, Any]] = []
    for clip in list(clips)[:cap]:
        status = str(clip.get("validation_status") or "").upper()
        signal = "REJECTED_BY_ADMIN" if status == "REJECTED" else "LOW_VIEWS_PUBLISHED"
        views = int(clip.get("views_count") if clip.get("views_count") is not None else (clip.get("views") or 0))
        entry: dict[str, Any] = {
            "signal": signal,
            "hook_text": clip.get("hook_text"),
            "yt_title": clip.get("yt_title"),
            "views_count": views,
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
        formatted.append({k: v for k, v in entry.items() if v is not None})

    return formatted


def derive_dynamic_duration_window(
    few_shot_examples: Sequence[Mapping[str, Any]] | None,
) -> tuple[int, int, float] | None:
    """Compute an adaptive (min_sec, max_sec, median_sec) duration window from >=2 winning clips."""
    if not few_shot_examples:
        return None
    durations: list[float] = []
    for item in few_shot_examples:
        raw = item.get("duration_sec")
        if raw is None:
            continue
        try:
            dur = float(raw)
        except (TypeError, ValueError):
            continue
        if 15.0 <= dur <= 90.0:
            durations.append(dur)

    if len(durations) < 2:
        return None

    med = float(statistics.median(durations))
    low = max(15, int(round(med - 6.0)))
    high = min(90, max(low + 6, int(round(med + 8.0))))
    return (low, high, round(med, 1))


def build_stage3_system_instruction(
    few_shot_examples: list[dict[str, Any]] | None = None,
    negative_examples: list[dict[str, Any]] | None = None,
) -> str:
    """Build Stage 3 system instruction with viral rules, few-shot winners, and anti-examples."""
    base = (
        "You are an elite viral short-form editor and multi-platform copywriter.\n"
        "Select the strongest 0 to 3 clips from Stage 2 candidates, refine exact timestamps "
        "(15-90s allowed; prefer a tight 22-35s sweet spot when a complete hook-to-payoff exists "
        "with zero dead air at 0.0s), and craft native copywriting:\n"
        "- Quality Gate (No Forced Clips):\n"
        "  * If NONE of the candidates have genuine viral/retention potential (e.g., pure footage without "
        "a strong hook or payoff, weak/generic filler, or low-value moments), return an empty clips list ([]) "
        "and provide a concise explanation in skip_reason. Do NOT inflate virality_score or force weak clips.\n"
        "- Viral Hook Selection (Playbook Rules):\n"
        "  * Prioritize direct personal call-out hooks ('lu/kamu' second-person mirror) and specific "
        "relatable daily-life scenes that trigger self-reminder reposts/shares.\n"
        "  * Avoid generic motivational clichés or dry technical formulas in the first 3 seconds.\n"
        "  * FYP-Safe: Avoid clips with explicit profanity/vulgar slurs that risk FYP suppression; "
        "prefer sharp, direct, clean conviction.\n"
        "- yt_title: SEO keyword-rich, <= 100 chars, include #Shorts\n"
        "- tiktok_caption: short comment-baiting / self-reminder caption + 4-5 trending hashtags\n"
        "- ig_caption: informative caption with save/share CTA"
    )
    sections = [base]

    dynamic_window = derive_dynamic_duration_window(few_shot_examples)
    if dynamic_window is not None:
        win_low, win_high, win_med = dynamic_window
        sections.append(
            "Adaptive Winning Duration (Learned from Channel Analytics):\n"
            f"Top historical clips on this channel cluster around {win_med:.1f}s. "
            f"Prefer {win_low}-{win_high}s windows when natural hook-to-payoff permits."
        )

    if few_shot_examples:
        capped = few_shot_examples[:5]
        sections.append(
            "High-Performing Historical Examples (Self-Learning Few-Shot Reference):\n"
            "Mirror the hook punchiness, pacing, and caption structure of these top-performing clips:\n"
            f"{json.dumps(capped, ensure_ascii=False, indent=2)}"
        )

    if negative_examples:
        capped_neg = negative_examples[:3]
        sections.append(
            "Negative Anti-Examples (Avoid These Patterns):\n"
            "Do NOT repeat the hook style, framing, or weak opening patterns of these rejected or "
            "low-performing historical clips:\n"
            f"{json.dumps(capped_neg, ensure_ascii=False, indent=2)}"
        )

    return "\n\n".join(sections)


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
        "From the Stage 2 candidate moments JSON below, select the best 0 to 3 clips, "
        "refine exact start_time/end_time (15-90s allowed; favor tight 22-35s hook-to-payoff windows "
        "with zero dead air at start), and write platform copy:\n"
        "- If no candidate is genuinely worth publishing, return an empty clips list ([]) and fill skip_reason.\n"
        "- Prefer direct personal call-outs / relatable daily-life scenes with high repost/share intent.\n"
        "- FYP-Safe: skip or avoid explicit profanity/slurs that trigger algorithmic suppression.\n"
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
    negative_examples: list[dict[str, Any]] | None = None,
    max_retries: int = 3,
    base_wait_sec: int = 65,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> StageResult[Stage3CuratedClips]:
    """Run Stage 3 text-only curation and copywriting using Gemini 4 Hydrogen."""
    system_instruction = build_stage3_system_instruction(
        few_shot_examples,
        negative_examples=negative_examples,
    )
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
