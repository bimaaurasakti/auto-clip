from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any
from google.genai import types

from worker.ai_pipeline.schemas import (
    Stage1Classification,
    Stage2Candidates,
    StageResult,
    VideoInputContext,
)
from worker.utils.retry import (
    RateLimitExhaustedError,
    call_with_retry,
    is_rate_limit_error,
)


def build_stage2_prompt(ctx: VideoInputContext, stage1: Stage1Classification) -> str:
    """Build Stage 2 video scanning prompt using video duration and Stage 1 guidance."""
    return (
        "Scan this video to find up to 10 high-retention short-clip candidate moments (aim for 5 to 10 when available).\n"
        f"Video duration: {ctx.duration_seconds:.0f} seconds.\n"
        f"Guidance from Stage 1:\n{stage1.model_dump_json(indent=2)}\n\n"
        "Requirements:\n"
        "- Avoid segments listed in avoid_segments.\n"
        "- Target duration per candidate between min_clip_sec and max_clip_sec.\n"
        "- Provide accurate approx_start_sec, approx_end_sec, visual notes, and dialogue snippet.\n"
        "- Quality gate: If the video has NO strong viral or high-retention short-clip moments "
        "(for example, pure B-roll/montage footage with no compelling verbal or visual hook), "
        "return an empty candidates list ([]) and explain briefly in skip_reason instead of forcing weak segments.\n"
    )


def run_stage2_scan(
    client: Any,
    ctx: VideoInputContext,
    stage1: Stage1Classification,
    *,
    model_name: str = "gemini-3.8-flash",
    max_retries: int = 3,
    base_wait_sec: int = 65,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> StageResult[Stage2Candidates]:
    """Run Stage 2 video scanning with Agentic Video Understanding via YouTube URL."""
    prompt = build_stage2_prompt(ctx, stage1)

    def _invoke_agentic():
        interactions = getattr(client, "interactions", None)
        if interactions is None:
            raise AttributeError("interactions API not available on client")
        return interactions.create(
            model=model_name,
            input=[
                {
                    "type": "video",
                    "uri": ctx.youtube_url,
                    "mime_type": "video/*",
                    "processing": "agentic",
                },
                {
                    "type": "text",
                    "text": prompt,
                },
            ],
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": Stage2Candidates.model_json_schema(),
            },
        )

    def _invoke_generate_content():
        return client.models.generate_content(
            model=model_name,
            contents=types.Content(
                parts=[
                    types.Part(
                        file_data=types.FileData(
                            file_uri=ctx.youtube_url,
                            mime_type="video/*",
                        )
                    ),
                    types.Part(text=prompt),
                ]
            ),
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=Stage2Candidates,
                temperature=0.3,
            ),
        )

    try:
        interaction = call_with_retry(
            _invoke_agentic,
            max_retries=max_retries,
            base_wait_sec=base_wait_sec,
            sleep_fn=sleep_fn,
        )
    except Exception as exc:  # noqa: BLE001
        if is_rate_limit_error(exc) or isinstance(exc, RateLimitExhaustedError):
            raise
        err_msg = str(exc).lower()
        err_code = getattr(exc, "code", None)
        if (
            isinstance(exc, AttributeError)
            or err_code in (404, 501)
            or "unsupported" in err_msg
            or "not found" in err_msg
            or "not_found" in err_msg
        ):
            response = call_with_retry(
                _invoke_generate_content,
                max_retries=max_retries,
                base_wait_sec=base_wait_sec,
                sleep_fn=sleep_fn,
            )
            parsed = getattr(response, "parsed", None)
            if parsed is None:
                parsed = Stage2Candidates.model_validate_json(response.text)
            usage = getattr(response, "usage_metadata", None)
            return StageResult(
                data=parsed,
                model_name=model_name,
                stage="SCAN",
                prompt_tokens=getattr(usage, "prompt_token_count", 0) or 0,
                output_tokens=getattr(usage, "candidates_token_count", 0) or 0,
            )
        raise

    output_text = getattr(interaction, "output_text", None)
    if not output_text or (isinstance(output_text, str) and not output_text.strip()):
        status = getattr(interaction, "status", None)
        errors = getattr(interaction, "errors", None)
        raise RuntimeError(
            f"Interactions API returned empty output_text (status={status!r}, errors={errors!r})"
        )

    parsed = Stage2Candidates.model_validate_json(output_text)
    usage = getattr(interaction, "usage", None)
    prompt_tokens = getattr(usage, "total_input_tokens", None)
    if prompt_tokens is None:
        prompt_tokens = getattr(usage, "input_tokens", 0)
    output_tokens = getattr(usage, "total_output_tokens", None)
    if output_tokens is None:
        output_tokens = getattr(usage, "output_tokens", 0)
    return StageResult(
        data=parsed,
        model_name=model_name,
        stage="SCAN",
        prompt_tokens=prompt_tokens or 0,
        output_tokens=output_tokens or 0,
    )
