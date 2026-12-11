from types import SimpleNamespace

from worker.ai_pipeline.schemas import ChapterItem, Stage1Classification, VideoInputContext
from worker.ai_pipeline.stage1_classify import (
    MAX_TRANSCRIPT_CHARS,
    build_stage1_prompt,
    run_stage1_classify,
)


class FakeModels:
    def __init__(self, parsed: Stage1Classification) -> None:
        self.parsed = parsed
        self.calls: list[dict] = []

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            parsed=self.parsed,
            text=self.parsed.model_dump_json(),
            usage_metadata=SimpleNamespace(prompt_token_count=120, candidates_token_count=45),
        )


def test_stage1_handles_missing_transcript_and_extracts_usage() -> None:
    expected = Stage1Classification(
        genre="podcast",
        language="id",
        tone_style="conversational",
        min_clip_sec=25,
        max_clip_sec=60,
        avoid_segments=["00:00-01:00 intro"],
        curation_guidance="Focus on sharp counter-arguments.",
    )
    fake_models = FakeModels(expected)
    fake_client = SimpleNamespace(models=fake_models)

    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=abc123",
        youtube_video_id="abc123",
        title="Podcast Teknologi Indonesia",
        description="Membahas AI di 2026.",
        duration_seconds=1800.0,
        chapters=[],
        transcript_text=None,
    )

    prompt = build_stage1_prompt(ctx)
    assert "No transcript available" in prompt

    result = run_stage1_classify(fake_client, ctx, model_name="gemini-3.5-flash-lite")

    assert result.stage == "CLASSIFY"
    assert result.model_name == "gemini-3.5-flash-lite"
    assert result.prompt_tokens == 120
    assert result.output_tokens == 45
    assert result.data.genre == "podcast"
    assert fake_models.calls[0]["config"].response_mime_type == "application/json"


def test_stage1_prompt_formats_chapters_and_truncates_transcript() -> None:
    long_transcript = "x" * (MAX_TRANSCRIPT_CHARS + 500)
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=xyz789",
        youtube_video_id="xyz789",
        title="Debat Ekonomi",
        description="D" * 2500,
        duration_seconds=600.0,
        chapters=[ChapterItem(title="Pembukaan", start_time=0.0, end_time=60.0)],
        transcript_text=long_transcript,
    )

    prompt = build_stage1_prompt(ctx)
    assert "- 0s..60s: Pembukaan" in prompt
    assert ("x" * MAX_TRANSCRIPT_CHARS) in prompt
    assert ("x" * (MAX_TRANSCRIPT_CHARS + 1)) not in prompt
    assert ("D" * 2001) not in prompt


def test_stage1_falls_back_to_json_text_and_handles_missing_usage() -> None:
    expected = Stage1Classification(
        genre="education",
        language="en",
        tone_style="structured",
        min_clip_sec=20,
        max_clip_sec=55,
        avoid_segments=[],
        curation_guidance="Keep concise explanations.",
    )

    class JsonFallbackModels:
        def generate_content(self, **kwargs):
            return SimpleNamespace(
                parsed=None,
                text=expected.model_dump_json(),
                usage_metadata=None,
            )

    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=edu1",
        youtube_video_id="edu1",
        title="Python Tips",
        duration_seconds=300.0,
    )

    result = run_stage1_classify(SimpleNamespace(models=JsonFallbackModels()), ctx)
    assert result.data == expected
    assert result.model_name == "gemini-3.5-flash-lite"
    assert result.prompt_tokens == 0
    assert result.output_tokens == 0


def test_stage1_retries_on_rate_limit() -> None:
    expected = Stage1Classification(
        genre="debate",
        language="id",
        tone_style="energetic",
        min_clip_sec=20,
        max_clip_sec=60,
        avoid_segments=[],
        curation_guidance="Highlight heated exchanges.",
    )

    class RateLimitError(Exception):
        code = 429

    class FlakyModels:
        def __init__(self) -> None:
            self.attempts = 0

        def generate_content(self, **kwargs):
            self.attempts += 1
            if self.attempts == 1:
                raise RateLimitError("429 RESOURCE_EXHAUSTED")
            return SimpleNamespace(
                parsed=expected,
                text=expected.model_dump_json(),
                usage_metadata=SimpleNamespace(prompt_token_count=10, candidates_token_count=5),
            )

    sleeps: list[float] = []
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=deb1",
        youtube_video_id="deb1",
        title="Debat",
        duration_seconds=900.0,
    )

    result = run_stage1_classify(
        SimpleNamespace(models=FlakyModels()),
        ctx,
        sleep_fn=sleeps.append,
    )
    assert len(sleeps) == 1
    assert sleeps[0] >= 65.0
    assert result.data.genre == "debate"
