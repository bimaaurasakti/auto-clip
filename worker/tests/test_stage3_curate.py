from types import SimpleNamespace

from worker.ai_pipeline.schemas import (
    CuratedClip,
    MomentCandidate,
    Stage1Classification,
    Stage2Candidates,
    Stage3CuratedClips,
)
from worker.ai_pipeline.stage3_curate import (
    build_stage3_prompt,
    build_stage3_system_instruction,
    derive_dynamic_duration_window,
    format_few_shot_examples,
    format_negative_examples,
    run_stage3_curate,
)


class FakeModels:
    def __init__(self, parsed: Stage3CuratedClips) -> None:
        self.parsed = parsed
        self.calls: list[dict] = []

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            parsed=self.parsed,
            text=self.parsed.model_dump_json(),
            usage_metadata=SimpleNamespace(prompt_token_count=210, candidates_token_count=160),
        )


def _sample_inputs() -> tuple[Stage1Classification, Stage2Candidates, Stage3CuratedClips]:
    stage1 = Stage1Classification(
        genre="education",
        language="id",
        tone_style="clear",
        min_clip_sec=20,
        max_clip_sec=55,
        avoid_segments=[],
        curation_guidance="Highlight practical takeaways.",
    )
    stage2 = Stage2Candidates(
        candidates=[
            MomentCandidate(
                candidate_id=1,
                approx_start_sec=60.0,
                approx_end_sec=105.0,
                hook_reason="Surprising fact",
                visual_notes="Slide diagram",
                dialogue_snippet="Ini kesalahan terbesar...",
            )
        ]
    )
    expected = Stage3CuratedClips(
        clips=[
            CuratedClip(
                rank=1,
                virality_score=91,
                start_time=61.5,
                end_time=102.0,
                hook_text="Kesalahan terbesar pemula!",
                yt_title="Kesalahan Terbesar Belajar Coding #Shorts",
                yt_description="Penjelasan singkat dan praktis.",
                tiktok_caption="Pernah ngalamin ini? #coding #belajar #tech #tips",
                ig_caption="Simpan postingan ini biar nggak lupa.",
                selection_rationale="High curiosity gap + complete payoff.",
            )
        ]
    )
    return stage1, stage2, expected


def test_stage3_curates_text_only_and_supports_few_shot_contract() -> None:
    stage1, stage2, expected = _sample_inputs()

    fake_models = FakeModels(expected)
    fake_client = SimpleNamespace(models=fake_models)

    prompt = build_stage3_prompt(
        stage1,
        stage2,
        few_shot_examples=[{"hook_text": "Contoh viral", "views": 50000}],
    )
    assert "Contoh viral" in prompt

    result = run_stage3_curate(
        fake_client,
        stage1,
        stage2,
        model_name="gemini-4-hydrogen",
        few_shot_examples=[{"hook_text": "Contoh viral", "views": 50000}],
    )

    assert result.stage == "CURATE"
    assert result.model_name == "gemini-4-hydrogen"
    assert result.prompt_tokens == 210
    assert result.output_tokens == 160
    assert result.data.clips[0].virality_score == 91
    assert isinstance(fake_models.calls[0]["contents"], str)
    assert fake_models.calls[0]["config"].response_mime_type == "application/json"
    assert "Contoh viral" in (fake_models.calls[0]["config"].system_instruction or "")


def test_format_few_shot_examples_ranks_caps_and_injects_into_system_instruction() -> None:
    raw_clips = [
        {
            "hook_text": f"Hook {i}",
            "yt_title": f"Title {i} #Shorts",
            "tiktok_caption": f"TT {i}",
            "ig_caption": f"IG {i}",
            "start_time": 10.0,
            "end_time": 42.0,
            "views_count": i * 1000,
            "likes_count": i * 50,
            "comments_count": i * 5,
        }
        for i in range(1, 8)
    ]
    formatted = format_few_shot_examples(raw_clips, max_examples=5)
    assert len(formatted) == 5
    assert formatted[0]["views_count"] == 7000
    assert formatted[0]["duration_sec"] == 32.0
    assert formatted[0]["engagement_rate_pct"] == 5.5

    sys_inst = build_stage3_system_instruction(formatted)
    assert "Self-Learning Few-Shot Reference" in sys_inst
    assert "Hook 7" in sys_inst
    assert "Hook 1" not in sys_inst

    base_inst = build_stage3_system_instruction(None)
    assert "Self-Learning Few-Shot Reference" not in base_inst


def test_stage3_prompt_omits_examples_block_when_none() -> None:
    stage1, stage2, _ = _sample_inputs()
    prompt = build_stage3_prompt(stage1, stage2, few_shot_examples=None)
    assert "High-Performing Historical Examples" not in prompt
    assert "Stage 1 Context:" in prompt
    assert "Stage 2 Candidates:" in prompt


def test_stage3_falls_back_to_json_text_and_handles_missing_usage() -> None:
    stage1, stage2, expected = _sample_inputs()

    class JsonFallbackModels:
        def generate_content(self, **kwargs):
            return SimpleNamespace(
                parsed=None,
                text=expected.model_dump_json(),
                usage_metadata=None,
            )

    result = run_stage3_curate(SimpleNamespace(models=JsonFallbackModels()), stage1, stage2)
    assert result.data == expected
    assert result.model_name == "gemini-4-hydrogen"
    assert result.prompt_tokens == 0
    assert result.output_tokens == 0


def test_stage3_retries_on_rate_limit() -> None:
    stage1, stage2, expected = _sample_inputs()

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
    result = run_stage3_curate(
        SimpleNamespace(models=FlakyModels()),
        stage1,
        stage2,
        sleep_fn=sleeps.append,
    )
    assert len(sleeps) == 1
    assert sleeps[0] >= 65.0
    assert result.data.clips[0].rank == 1


def test_stage3_prompts_embed_viral_playbook_and_fyp_safe_rules() -> None:
    stage1, stage2, _ = _sample_inputs()
    sys_inst = build_stage3_system_instruction(None)
    prompt = build_stage3_prompt(stage1, stage2, few_shot_examples=None)

    for text in (sys_inst, prompt):
        assert "22-35s" in text
        assert "FYP-Safe" in text
        assert "personal call-out" in text


def test_stage3_self_learning_v2_dynamic_duration_and_negative_anti_examples() -> None:
    # Cold-start (< 2 durations) returns None
    assert derive_dynamic_duration_window([{"duration_sec": 30.0}]) is None

    winners = format_few_shot_examples(
        [
            {"hook_text": "Win 1", "start_time": 0.0, "end_time": 40.0, "views_count": 50000},
            {"hook_text": "Win 2", "start_time": 10.0, "end_time": 54.0, "views_count": 40000},
        ]
    )
    window = derive_dynamic_duration_window(winners)
    assert window == (36, 50, 42.0)

    negatives = format_negative_examples(
        [
            {
                "validation_status": "REJECTED",
                "hook_text": "Hook terlalu klise",
                "start_time": 0.0,
                "end_time": 25.0,
                "views_count": 0,
            },
            {
                "validation_status": "PUBLISHED",
                "hook_text": "Rumus kering 4 persen",
                "start_time": 0.0,
                "end_time": 16.0,
                "views_count": 446,
            },
        ]
    )
    assert negatives[0]["signal"] == "REJECTED_BY_ADMIN"
    assert negatives[1]["signal"] == "LOW_VIEWS_PUBLISHED"

    sys_inst = build_stage3_system_instruction(winners, negative_examples=negatives)
    assert "Adaptive Winning Duration" in sys_inst
    assert "36-50s" in sys_inst
    assert "Negative Anti-Examples (Avoid These Patterns)" in sys_inst
    assert "Hook terlalu klise" in sys_inst
    assert "Rumus kering 4 persen" in sys_inst

    stage1, stage2, expected = _sample_inputs()
    fake_models = FakeModels(expected)
    run_stage3_curate(
        SimpleNamespace(models=fake_models),
        stage1,
        stage2,
        few_shot_examples=winners,
        negative_examples=negatives,
    )
    sent_sys = fake_models.calls[0]["config"].system_instruction or ""
    assert "Negative Anti-Examples" in sent_sys
    assert "36-50s" in sent_sys


def test_stage3_prompts_allow_empty_clips_and_curate_parses_skip_reason() -> None:
    stage1, stage2, _ = _sample_inputs()
    sys_inst = build_stage3_system_instruction(None)
    prompt = build_stage3_prompt(stage1, stage2, few_shot_examples=None)

    for text in (sys_inst, prompt):
        assert "skip_reason" in text
        assert "empty" in text.lower() or "0" in text

    empty_expected = Stage3CuratedClips(
        clips=[],
        skip_reason="Tidak ada momen dengan hook viral yang cukup kuat.",
    )
    fake_models = FakeModels(empty_expected)
    result = run_stage3_curate(SimpleNamespace(models=fake_models), stage1, stage2)
    assert result.data.clips == []
    assert result.data.skip_reason == "Tidak ada momen dengan hook viral yang cukup kuat."
