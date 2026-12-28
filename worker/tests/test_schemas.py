import pytest
from pydantic import ValidationError

from worker.ai_pipeline.schemas import (
    ChapterItem,
    CuratedClip,
    MomentCandidate,
    Stage1Classification,
    Stage2Candidates,
    Stage3CuratedClips,
    StageResult,
    VideoInputContext,
)


def test_video_input_context_accepts_missing_transcript() -> None:
    ctx = VideoInputContext(
        youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        youtube_video_id="dQw4w9WgXcQ",
        title="Sample Podcast",
        description="A deep dive.",
        duration_seconds=1200.0,
        chapters=[ChapterItem(title="Intro", start_time=0.0, end_time=60.0)],
        transcript_text=None,
    )
    assert ctx.transcript_text is None
    assert len(ctx.chapters) == 1


def test_curated_clip_validates_duration_and_title_length() -> None:
    valid = CuratedClip(
        rank=1,
        virality_score=92,
        start_time=120.0,
        end_time=165.0,
        hook_text="Rahasia yang jarang dibahas!",
        yt_title="Rahasia Produktivitas Developer Senior #Shorts",
        yt_description="Simak penjelasan lengkapnya.",
        tiktok_caption="Setuju nggak sama poin ini? #coding #tech #dev #tips",
        ig_caption="Simpan video ini buat pengingat nanti! CTA di komentar.",
        selection_rationale="Strong hook and crisp payoff.",
    )
    assert valid.duration_seconds == 45.0

    with pytest.raises(ValidationError):
        CuratedClip(
            rank=1,
            virality_score=90,
            start_time=100.0,
            end_time=105.0,
            hook_text="Hook",
            yt_title="Valid Title",
            yt_description="Desc",
            tiktok_caption="Cap",
            ig_caption="IG",
            selection_rationale="Too short",
        )

    with pytest.raises(ValidationError):
        CuratedClip(
            rank=1,
            virality_score=90,
            start_time=100.0,
            end_time=130.0,
            hook_text="Hook",
            yt_title="X" * 101,
            yt_description="Desc",
            tiktok_caption="Cap",
            ig_caption="IG",
            selection_rationale="Title too long",
        )


def test_stage2_and_stage3_allow_empty_results_with_skip_reason_and_enforce_max() -> None:
    empty_s2 = Stage2Candidates(
        candidates=[],
        skip_reason="Video hanya berisi footage B-roll tanpa hook verbal maupun visual yang kuat.",
    )
    assert empty_s2.candidates == []
    assert "footage" in (empty_s2.skip_reason or "")

    with pytest.raises(ValidationError):
        Stage2Candidates(
            candidates=[
                MomentCandidate(
                    candidate_id=i + 1,
                    approx_start_sec=float(i * 30),
                    approx_end_sec=float(i * 30 + 25),
                    hook_reason="h",
                    visual_notes="v",
                    dialogue_snippet="d",
                )
                for i in range(11)
            ]
        )

    clip = CuratedClip(
        rank=1,
        virality_score=88,
        start_time=10.0,
        end_time=40.0,
        hook_text="Hook",
        yt_title="Short Title #Shorts",
        yt_description="Desc",
        tiktok_caption="TikTok",
        ig_caption="IG",
        selection_rationale="Good.",
    )
    stage3 = Stage3CuratedClips(clips=[clip])
    wrapped = StageResult(
        data=stage3,
        model_name="gemini-4-hydrogen",
        stage="CURATE",
        prompt_tokens=500,
        output_tokens=200,
    )
    assert wrapped.data.clips[0].rank == 1

    empty_s3 = Stage3CuratedClips(
        clips=[],
        skip_reason="Semua kandidat tidak memenuhi standar hook viral.",
    )
    assert empty_s3.clips == []
    assert empty_s3.skip_reason == "Semua kandidat tidak memenuhi standar hook viral."

    with pytest.raises(ValidationError):
        Stage3CuratedClips(clips=[clip, clip, clip, clip])


def test_ai_stage_schemas_are_compatible_with_google_genai_schema_transformer() -> None:
    from google.genai import _transformers
    from worker.ai_pipeline.schemas import (
        Stage1Classification,
        Stage2Candidates,
        Stage3CuratedClips,
    )

    for schema_cls in (Stage1Classification, Stage2Candidates, Stage3CuratedClips):
        transformed = _transformers.t_schema(None, schema_cls)
        assert transformed is not None
