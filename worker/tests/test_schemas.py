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


def test_stage3_enforces_1_to_3_clips_and_stage_result_wraps() -> None:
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

    with pytest.raises(ValidationError):
        Stage3CuratedClips(clips=[])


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
