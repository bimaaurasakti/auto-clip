from types import SimpleNamespace

from worker.ai_pipeline.schemas import (
    MomentCandidate,
    Stage1Classification,
    Stage2Candidates,
    VideoInputContext,
)
from worker.ai_pipeline.stage2_scan import run_stage2_scan


def _sample_ctx_and_stage1():
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=abc123",
        youtube_video_id="abc123",
        title="Debate AI",
        duration_seconds=900.0,
    )
    stage1 = Stage1Classification(
        genre="debate",
        language="id",
        tone_style="intense",
        min_clip_sec=20,
        max_clip_sec=60,
        avoid_segments=[],
        curation_guidance="Pick sharp rebuttals.",
    )
    return ctx, stage1


def test_stage2_uses_agentic_interactions_api_first() -> None:
    ctx, stage1 = _sample_ctx_and_stage1()
    candidates = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=1,
                approx_start_sec=120.0,
                approx_end_sec=165.0,
                hook_reason="Strong opening question",
                visual_notes="Close-up speaker",
                dialogue_snippet="Kenapa ini penting?",
            )
        ]
    )

    recorded_calls: list[dict] = []

    class FakeInteractions:
        def create(self, **kwargs):
            recorded_calls.append(kwargs)
            return SimpleNamespace(
                output_text=candidates.model_dump_json(),
                usage=SimpleNamespace(total_input_tokens=300, total_output_tokens=90),
            )

    fake_client = SimpleNamespace(interactions=FakeInteractions(), models=None)
    result = run_stage2_scan(fake_client, ctx, stage1, model_name="gemini-3.8-flash")

    assert result.stage == "SCAN"
    assert result.prompt_tokens == 300
    assert result.output_tokens == 90
    assert recorded_calls[0]["input"][0]["processing"] == "agentic"
    assert recorded_calls[0]["input"][0]["uri"] == ctx.youtube_url


def test_stage2_falls_back_to_legacy_input_output_tokens() -> None:
    ctx, stage1 = _sample_ctx_and_stage1()
    candidates = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=1,
                approx_start_sec=10.0,
                approx_end_sec=40.0,
                hook_reason="Hook",
                visual_notes="Studio",
                dialogue_snippet="Halo",
            )
        ]
    )

    class FakeInteractions:
        def create(self, **kwargs):
            return SimpleNamespace(
                output_text=candidates.model_dump_json(),
                usage=SimpleNamespace(input_tokens=150, output_tokens=45),
            )

    fake_client = SimpleNamespace(interactions=FakeInteractions(), models=None)
    result = run_stage2_scan(fake_client, ctx, stage1, model_name="gemini-3.8-flash")

    assert result.prompt_tokens == 150
    assert result.output_tokens == 45


def test_stage2_falls_back_to_generate_content_if_interactions_unavailable() -> None:
    ctx, stage1 = _sample_ctx_and_stage1()
    candidates = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=1,
                approx_start_sec=10.0,
                approx_end_sec=45.0,
                hook_reason="Hook",
                visual_notes="Studio",
                dialogue_snippet="Quote",
            )
        ]
    )

    class FakeModels:
        def generate_content(self, **kwargs):
            return SimpleNamespace(
                parsed=candidates,
                text=candidates.model_dump_json(),
                usage_metadata=SimpleNamespace(prompt_token_count=400, candidates_token_count=80),
            )

    fake_client = SimpleNamespace(models=FakeModels())
    result = run_stage2_scan(fake_client, ctx, stage1, model_name="gemini-3.8-flash")

    assert result.data.candidates[0].candidate_id == 1
    assert result.prompt_tokens == 400


def test_stage2_falls_back_on_unsupported_error_and_parses_json_text() -> None:
    ctx, stage1 = _sample_ctx_and_stage1()
    candidates = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=2,
                approx_start_sec=50.0,
                approx_end_sec=90.0,
                hook_reason="Counterpoint",
                visual_notes="Wide shot",
                dialogue_snippet="Faktanya tidak begitu.",
            )
        ]
    )

    class UnsupportedInteractions:
        def create(self, **kwargs):
            raise RuntimeError("Agentic processing is unsupported for this model")

    class JsonOnlyModels:
        def __init__(self) -> None:
            self.calls: list[dict] = []

        def generate_content(self, **kwargs):
            self.calls.append(kwargs)
            return SimpleNamespace(
                parsed=None,
                text=candidates.model_dump_json(),
                usage_metadata=None,
            )

    fake_models = JsonOnlyModels()
    fake_client = SimpleNamespace(interactions=UnsupportedInteractions(), models=fake_models)
    result = run_stage2_scan(fake_client, ctx, stage1)

    assert result.model_name == "gemini-3.8-flash"
    assert result.data == candidates
    assert result.prompt_tokens == 0
    assert result.output_tokens == 0
    assert fake_models.calls[0]["contents"].parts[0].file_data.file_uri == ctx.youtube_url


def test_stage2_does_not_fallback_when_rate_limit_exhausted() -> None:
    import pytest

    from worker.utils.retry import RateLimitExhaustedError

    ctx, stage1 = _sample_ctx_and_stage1()

    class RateLimitError(Exception):
        code = 429

    class RateLimitedInteractions:
        def create(self, **kwargs):
            raise RateLimitError("429 RESOURCE_EXHAUSTED")

    models_called = False

    class SentinelModels:
        def generate_content(self, **kwargs):
            nonlocal models_called
            models_called = True
            raise AssertionError("Should not fall back to generate_content on rate limit")

    sleeps: list[float] = []
    fake_client = SimpleNamespace(interactions=RateLimitedInteractions(), models=SentinelModels())

    with pytest.raises(RateLimitExhaustedError):
        run_stage2_scan(
            fake_client,
            ctx,
            stage1,
            max_retries=1,
            base_wait_sec=65,
            sleep_fn=sleeps.append,
        )

    assert len(sleeps) == 1
    assert sleeps[0] >= 65.0
    assert models_called is False


def test_stage2_reraises_unexpected_errors_without_fallback() -> None:
    import pytest

    ctx, stage1 = _sample_ctx_and_stage1()

    class BrokenInteractions:
        def create(self, **kwargs):
            raise ValueError("Invalid JSON schema payload")

    class SentinelModels:
        def generate_content(self, **kwargs):
            raise AssertionError("Should not fall back on unrelated ValueError")

    fake_client = SimpleNamespace(interactions=BrokenInteractions(), models=SentinelModels())

    with pytest.raises(ValueError, match="Invalid JSON schema payload"):
        run_stage2_scan(fake_client, ctx, stage1)


def test_stage2_falls_back_on_404_not_found_api_error() -> None:
    ctx, stage1 = _sample_ctx_and_stage1()
    candidates = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=3,
                approx_start_sec=15.0,
                approx_end_sec=55.0,
                hook_reason="Key claim",
                visual_notes="Medium shot",
                dialogue_snippet="Ini buktinya.",
            )
        ]
    )

    class NotFoundAPIError(Exception):
        code = 404

    class NotFoundInteractions:
        def create(self, **kwargs):
            raise NotFoundAPIError("404 NOT_FOUND: Model endpoint not_found")

    class FallbackModels:
        def generate_content(self, **kwargs):
            return SimpleNamespace(
                parsed=candidates,
                text=candidates.model_dump_json(),
                usage_metadata=SimpleNamespace(prompt_token_count=210, candidates_token_count=60),
            )

    fake_client = SimpleNamespace(interactions=NotFoundInteractions(), models=FallbackModels())
    result = run_stage2_scan(fake_client, ctx, stage1)

    assert result.data == candidates
    assert result.prompt_tokens == 210
    assert result.output_tokens == 60


def test_stage2_raises_descriptive_error_when_interaction_output_text_empty() -> None:
    import pytest

    ctx, stage1 = _sample_ctx_and_stage1()

    class EmptyOutputInteractions:
        def create(self, **kwargs):
            return SimpleNamespace(
                output_text="",
                status="failed",
                errors=["video unavailable"],
            )

    class SentinelModels:
        def generate_content(self, **kwargs):
            raise AssertionError("Should not fall back on empty output_text")

    fake_client = SimpleNamespace(interactions=EmptyOutputInteractions(), models=SentinelModels())

    with pytest.raises(RuntimeError, match="failed.*video unavailable"):
        run_stage2_scan(fake_client, ctx, stage1)


def test_stage2_prompt_allows_empty_candidates_and_parses_skip_reason() -> None:
    from worker.ai_pipeline.stage2_scan import build_stage2_prompt

    ctx, stage1 = _sample_ctx_and_stage1()
    prompt = build_stage2_prompt(ctx, stage1)
    assert "empty" in prompt.lower()
    assert "skip_reason" in prompt

    empty_payload = Stage2Candidates(
        candidates=[],
        skip_reason="Video hanya berisi dokumentasi footage tanpa dialog atau hook kuat.",
    )

    class EmptyCandidatesInteractions:
        def create(self, **kwargs):
            return SimpleNamespace(
                output_text=empty_payload.model_dump_json(),
                usage=SimpleNamespace(total_input_tokens=250, total_output_tokens=40),
            )

    fake_client = SimpleNamespace(interactions=EmptyCandidatesInteractions(), models=None)
    result = run_stage2_scan(fake_client, ctx, stage1)
    assert result.data.candidates == []
    assert "dokumentasi footage" in (result.data.skip_reason or "")

