from __future__ import annotations

from typing import Generic, Literal, TypeVar
from pydantic import BaseModel, Field, model_validator

T = TypeVar("T", bound=BaseModel)


class ChapterItem(BaseModel):
    title: str
    start_time: float = Field(ge=0.0)
    end_time: float = Field(ge=0.0)


class VideoInputContext(BaseModel):
    youtube_url: str
    youtube_video_id: str
    title: str
    description: str = ""
    duration_seconds: float = Field(gt=0.0)
    chapters: list[ChapterItem] = Field(default_factory=list)
    transcript_text: str | None = None
    channel_id: str | None = None
    channel_name: str | None = None


class Stage1Classification(BaseModel):
    genre: Literal[
        "podcast",
        "education",
        "debate",
        "gaming",
        "interview",
        "commentary",
        "other",
    ]
    language: str = Field(description="ISO-639-1 language code such as 'id' or 'en'.")
    tone_style: str = Field(description="Dominant tone and speaking style.")
    min_clip_sec: int = Field(ge=15, le=60)
    max_clip_sec: int = Field(ge=20, le=90)
    avoid_segments: list[str] = Field(
        default_factory=list,
        description="Filler, sponsor, or intro/outro segments to skip.",
    )
    curation_guidance: str = Field(description="Guidance for Stage 2 video scanning.")

    @model_validator(mode="after")
    def validate_duration_range(self) -> Stage1Classification:
        if self.max_clip_sec < self.min_clip_sec:
            raise ValueError("max_clip_sec must be >= min_clip_sec")
        return self


class MomentCandidate(BaseModel):
    candidate_id: int = Field(ge=1)
    approx_start_sec: float = Field(ge=0.0)
    approx_end_sec: float = Field(ge=0.0)
    hook_reason: str
    visual_notes: str
    dialogue_snippet: str

    @model_validator(mode="after")
    def validate_bounds(self) -> MomentCandidate:
        if self.approx_end_sec <= self.approx_start_sec:
            raise ValueError("approx_end_sec must be > approx_start_sec")
        return self


class Stage2Candidates(BaseModel):
    candidates: list[MomentCandidate] = Field(default_factory=list, min_length=0, max_length=10)
    skip_reason: str | None = Field(
        default=None,
        description="Optional reason why the video has no viable short-clip candidates when candidates is empty.",
    )


class CuratedClip(BaseModel):
    rank: int = Field(ge=1, le=3)
    virality_score: int = Field(ge=1, le=100)
    start_time: float = Field(ge=0.0)
    end_time: float = Field(ge=0.0)
    hook_text: str = Field(min_length=1, max_length=120)
    yt_title: str = Field(min_length=1, max_length=100)
    yt_description: str = Field(min_length=1)
    tiktok_caption: str = Field(min_length=1)
    ig_caption: str = Field(min_length=1)
    selection_rationale: str

    @property
    def duration_seconds(self) -> float:
        return round(self.end_time - self.start_time, 3)

    @model_validator(mode="after")
    def validate_clip_window(self) -> CuratedClip:
        duration = self.end_time - self.start_time
        if duration < 15.0 or duration > 90.0:
            raise ValueError("Clip duration must be between 15 and 90 seconds.")
        return self


class Stage3CuratedClips(BaseModel):
    clips: list[CuratedClip] = Field(default_factory=list, min_length=0, max_length=3)
    skip_reason: str | None = Field(
        default=None,
        description="Optional reason why no clips were selected when clips is empty.",
    )


class StageResult(BaseModel, Generic[T]):
    data: T
    model_name: str
    stage: Literal["CLASSIFY", "SCAN", "CURATE"]
    prompt_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
