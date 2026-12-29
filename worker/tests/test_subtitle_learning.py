from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

from worker.media.subtitle import SubtitleSegment, WordTiming
from worker.media.subtitle_learning import (
    CorrectionRule,
    SubtitleMemory,
    apply_deterministic_rules,
    build_whisper_conditioning,
    compute_segment_replacements,
    memory_from_dicts,
    post_correct_with_gemini,
)


def _seg(words: list[tuple[str, float, float]]) -> SubtitleSegment:
    return SubtitleSegment(
        start=words[0][1],
        end=words[-1][2],
        words=[WordTiming(word=w, start=s, end=e) for w, s, e in words],
    )


def test_build_whisper_conditioning_prioritizes_channel_and_bounds_prompt() -> None:
    memory = SubtitleMemory(
        rules=[
            CorrectionRule(wrong_text="autoklip", correct_text="AutoClip", scope="GLOBAL", occurrence_count=5),
            CorrectionRule(wrong_text="bimaai", correct_text="BimaAI", scope="CHANNEL", channel_id="ch1", occurrence_count=1),
            CorrectionRule(wrong_text="mati", correct_text="Nonaktif", scope="GLOBAL", is_active=False),
        ]
    )
    hotwords, prompt = build_whisper_conditioning(memory, max_hotwords=10, max_prompt_chars=200)
    assert hotwords is not None
    assert hotwords.startswith("BimaAI, AutoClip")
    assert "Nonaktif" not in hotwords
    assert prompt is not None
    assert "BimaAI" in prompt
    assert "AutoClip" in prompt


def test_apply_deterministic_rules_single_and_multiword_preserves_timestamps() -> None:
    segments = [
        _seg([("pakai", 0.0, 0.3), ("oto", 0.3, 0.5), ("klip,", 0.5, 0.8), ("jokoui", 0.8, 1.2)]),
    ]
    rules = [
        CorrectionRule(wrong_text="oto klip", correct_text="AutoClip", scope="GLOBAL", auto_apply_rule=True),
        CorrectionRule(wrong_text="jokoui", correct_text="Jokowi", scope="CHANNEL", channel_id="ch1", auto_apply_rule=True),
        CorrectionRule(wrong_text="pakai", correct_text="GUNAKAN", scope="GLOBAL", auto_apply_rule=False),
    ]
    corrected = apply_deterministic_rules(segments, rules)
    words = corrected[0].words
    assert [w.word for w in words] == ["pakai", "AutoClip,", "Jokowi"]
    assert words[1].start == 0.3
    assert words[1].end == 0.8
    assert words[2].start == 0.8
    assert words[2].end == 1.2


def test_apply_deterministic_rules_channel_overrides_global() -> None:
    segments = [_seg([("skil", 0.0, 0.4)])]
    rules = [
        CorrectionRule(wrong_text="skil", correct_text="skill", scope="GLOBAL", occurrence_count=10, auto_apply_rule=True),
        CorrectionRule(wrong_text="skil", correct_text="SKIL", scope="CHANNEL", channel_id="ch1", occurrence_count=2, auto_apply_rule=True),
    ]
    corrected = apply_deterministic_rules(segments, rules)
    assert corrected[0].words[0].word == "SKIL"


def test_compute_segment_replacements_extracts_word_and_phrase_diffs() -> None:
    before = [_seg([("ini", 0.0, 0.2), ("skil", 0.2, 0.5), ("saya", 0.5, 0.8)])]
    after = [_seg([("ini", 0.0, 0.2), ("skill", 0.2, 0.5), ("saya", 0.5, 0.8)])]
    assert compute_segment_replacements(before, after) == [{"wrong": "skil", "right": "skill"}]


def test_post_correct_with_gemini_diff_only_preserves_timestamps() -> None:
    segments = [_seg([("cara", 0.0, 0.3), ("bikin", 0.3, 0.6), ("otoklip", 0.6, 1.0)])]
    memory = SubtitleMemory(
        rules=[CorrectionRule(wrong_text="otoklip", correct_text="AutoClip")],
        few_shot_examples=[{"wrong": "otoklip", "right": "AutoClip"}],
    )
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value = SimpleNamespace(
        text='[{"i": 2, "w": "AutoClip"}, {"i": 99, "w": "Ignored"}]'
    )
    result = post_correct_with_gemini(
        fake_client,
        segments,
        memory=memory,
        language="id",
        model_name="gemini-3.5-flash-lite",
    )
    assert [w.word for w in result[0].words] == ["cara", "bikin", "AutoClip"]
    assert result[0].words[2].start == 0.6
    assert result[0].words[2].end == 1.0


def test_post_correct_with_gemini_fails_safe_on_error() -> None:
    segments = [_seg([("halo", 0.0, 0.3), ("dunia", 0.3, 0.6)])]
    memory = SubtitleMemory(few_shot_examples=[{"wrong": "duna", "right": "dunia"}])
    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = RuntimeError("rate limit")

    result = post_correct_with_gemini(fake_client, segments, memory=memory, max_retries=1, base_wait_sec=0)
    assert [w.word for w in result[0].words] == ["halo", "dunia"]


def test_memory_from_dicts_parses_rules_and_examples() -> None:
    mem = memory_from_dicts(
        {
            "rules": [
                {
                    "wrong_text": "supabes",
                    "correct_text": "Supabase",
                    "scope": "GLOBAL",
                    "occurrence_count": 3,
                    "is_active": True,
                    "auto_apply_rule": True,
                }
            ],
            "few_shot_examples": [{"wrong": "supabes", "right": "Supabase"}],
        }
    )
    assert len(mem.deterministic_rules) == 1
    assert mem.hotword_terms == ["Supabase"]
    assert mem.few_shot_examples == [{"wrong": "supabes", "right": "Supabase"}]


def test_preserve_edited_words_on_retrim_keeps_edits_and_new_tail_and_shifts_delta() -> None:
    from worker.media.subtitle import SubtitleSegment, WordTiming
    from worker.media.subtitle_learning import preserve_edited_words_on_retrim

    old_segments = [
        SubtitleSegment(
            start=1.0,
            end=2.0,
            words=[
                WordTiming(word="bisnis", start=1.0, end=1.4),
                WordTiming(word="riilnya", start=1.5, end=2.0),
            ],
        )
    ]
    new_segments = [
        SubtitleSegment(
            start=1.0,
            end=2.0,
            words=[
                WordTiming(word="bisnis", start=1.05, end=1.45),
                WordTiming(word="serialnya", start=1.55, end=2.05),
            ],
        ),
        SubtitleSegment(
            start=5.0,
            end=6.0,
            words=[WordTiming(word="baru", start=5.0, end=6.0)],
        ),
    ]
    merged = preserve_edited_words_on_retrim(old_segments, new_segments, start_delta_sec=0.0)
    assert [w.word for w in merged[0].words] == ["bisnis", "riilnya"]
    assert [w.word for w in merged[1].words] == ["baru"]

    # Negative start_delta_sec: clip start moved later by 2s (prev=10, new=12 -> delta=-2)
    old_shifted = [
        SubtitleSegment(
            start=5.0,
            end=6.0,
            words=[WordTiming(word="riilnya", start=5.0, end=6.0)],
        )
    ]
    new_shifted = [
        SubtitleSegment(
            start=3.0,
            end=4.0,
            words=[WordTiming(word="serialnya", start=3.1, end=4.0)],
        )
    ]
    merged_shifted = preserve_edited_words_on_retrim(old_shifted, new_shifted, start_delta_sec=-2.0)
    assert merged_shifted[0].words[0].word == "riilnya"
