from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any
from google.genai import types

from worker.ai_pipeline.schemas import Stage1Classification, StageResult, VideoInputContext
from worker.utils.retry import call_with_retry

MAX_TRANSCRIPT_CHARS = 18_000


def build_stage1_prompt(ctx: VideoInputContext) -> str:
    """Build Stage 1 classification prompt from video metadata and optional transcript."""
    chapters_text = (
        "\n".join(f"- {c.start_time:.0f}s..{c.end_time:.0f}s: {c.title}" for c in ctx.chapters)
        if ctx.chapters
        else "None"
    )
    transcript_block = (
        ctx.transcript_text[:MAX_TRANSCRIPT_CHARS]
        if ctx.transcript_text
        else "No transcript available. Infer genre and guidance strictly from title, description, and chapters."
    )
    return (
        "You are a viral short-form video strategist.\n"
        "Analyze the YouTube metadata and transcript below to produce curation guidance "
        "for downstream video scanning.\n\n"
        f"Title: {ctx.title}\n"
        f"Duration (sec): {ctx.duration_seconds:.0f}\n"
        f"Description:\n{ctx.description[:2000]}\n\n"
        f"Chapters:\n{chapters_text}\n\n"
        f"Transcript:\n{transcript_block}\n"
    )


def run_stage1_classify(
    client: Any,
    ctx: VideoInputContext,
    *,
    model_name: str = "gemini-3.5-flash-lite",
    max_retries: int = 3,
    base_wait_sec: int = 65,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> StageResult[Stage1Classification]:
    """Run Stage 1 metadata + transcript classification using Gemini Flash-Lite."""
    prompt = build_stage1_prompt(ctx)

    def _invoke():
        return client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=Stage1Classification,
                temperature=0.2,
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
        parsed = Stage1Classification.model_validate_json(response.text)

    usage = getattr(response, "usage_metadata", None)
    return StageResult(
        data=parsed,
        model_name=model_name,
        stage="CLASSIFY",
        prompt_tokens=getattr(usage, "prompt_token_count", 0) or 0,
        output_tokens=getattr(usage, "candidates_token_count", 0) or 0,
    )
