from pathlib import Path
from types import SimpleNamespace

import pytest

from worker.media.subtitle import (
    SubtitleSegment,
    WordTiming,
    build_karaoke_ass,
    build_viral_single_word_ass,
    extract_clip_audio,
    format_ass_timestamp,
    transcribe_to_ass,
)


def test_format_ass_timestamp_formats_centiseconds_and_clamps_negative() -> None:
    assert format_ass_timestamp(-1.5) == "0:00:00.00"
    assert format_ass_timestamp(0.0) == "0:00:00.00"
    assert format_ass_timestamp(65.432) == "0:01:05.43"
    assert format_ass_timestamp(3661.99) == "1:01:01.99"


def test_build_karaoke_ass_generates_kf_tags_and_wraps_lines() -> None:
    segments = [
        SubtitleSegment(
            start=0.5,
            end=3.2,
            words=[
                WordTiming(word="Ini", start=0.5, end=0.9),
                WordTiming(word="rahasia", start=0.9, end=1.5),
                WordTiming(word="yang", start=1.5, end=1.8),
                WordTiming(word="jarang", start=1.8, end=2.3),
                WordTiming(word="orang", start=2.3, end=2.7),
                WordTiming(word="tahu", start=2.7, end=3.2),
            ],
        )
    ]

    ass_content = build_karaoke_ass(segments)
    assert "[Script Info]" in ass_content
    assert "PlayResX: 1080" in ass_content
    assert "PlayResY: 1920" in ass_content
    assert "[V4+ Styles]" in ass_content
    assert "[Events]" in ass_content
    assert r"{\kf40}Ini" in ass_content
    assert r"{\kf60}rahasia" in ass_content
    # Should split 6 words into multiple Dialogue lines (max 4 words per chunk)
    dialogue_lines = [line for line in ass_content.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogue_lines) == 2


def test_transcribe_to_ass_writes_file_using_mock_model(tmp_path: Path) -> None:
    media = tmp_path / "audio.wav"
    media.write_bytes(b"RIFF")
    out_ass = tmp_path / "subs" / "clip.ass"

    fake_segment = SimpleNamespace(
        start=0.2,
        end=1.4,
        words=[
            SimpleNamespace(word="Halo ", start=0.2, end=0.7),
            SimpleNamespace(word="dunia", start=0.7, end=1.4),
        ],
    )

    class FakeModel:
        def transcribe(self, path: str, **kwargs):
            assert path == str(media)
            assert kwargs.get("word_timestamps") is True
            return [fake_segment], SimpleNamespace(language="id")

    result = transcribe_to_ass(media, out_ass, model_factory=lambda **_: FakeModel())
    assert result == out_ass
    assert out_ass.exists()
    text = out_ass.read_text(encoding="utf-8")
    assert r"{\kf50}Halo" in text
    assert r"{\kf70}dunia" in text


def test_transcribe_to_ass_returns_none_when_no_words_detected(tmp_path: Path) -> None:
    media = tmp_path / "silent.wav"
    media.write_bytes(b"RIFF")
    out_ass = tmp_path / "silent.ass"

    class SilentModel:
        def transcribe(self, path: str, **kwargs):
            return [], SimpleNamespace(language="id")

    result = transcribe_to_ass(media, out_ass, model_factory=lambda **_: SilentModel())
    assert result is None
    assert not out_ass.exists()


def test_extract_clip_audio_invokes_ffmpeg_with_relative_seek(tmp_path: Path) -> None:
    src = tmp_path / "seg.mp4"
    src.write_bytes(b"video")
    wav = tmp_path / "audio.wav"
    captured: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured.append(cmd)
        wav.write_bytes(b"RIFF")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    res = extract_clip_audio(
        src,
        wav,
        clip_start_sec=60.0,
        clip_end_sec=90.0,
        source_offset_sec=55.0,
        run_cmd=fake_run,
    )
    assert res == wav
    cmd = captured[0]
    assert "-ss" in cmd and cmd[cmd.index("-ss") + 1] == "5.000"
    assert "-t" in cmd and cmd[cmd.index("-t") + 1] == "30.000"
    assert "-vn" in cmd
    assert "16000" in cmd


def test_build_viral_single_word_ass_renders_one_uppercase_centered_word_per_event() -> None:
    segments = [
        SubtitleSegment(
            start=0.0,
            end=1.2,
            words=[
                WordTiming(word="Lu", start=0.0, end=0.5),
                WordTiming(word="tukang", start=0.4, end=0.8),
                WordTiming(word="bohong", start=0.8, end=1.2),
            ],
        )
    ]

    ass = build_viral_single_word_ass(segments)
    assert "Style: ViralWord,Roboto,88,&H00FFFFFF,&H00FFFFFF" in ass
    assert ",1,1.5,5,5,80,80,0,1" in ass
    dialogues = [line for line in ass.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogues) == 3
    assert r"{\fscx92\fscy92\t(0,80,\fscx100\fscy100)}LU" in dialogues[0]
    # Clamped end timestamp prevents overlap with next word at 0.40s
    assert "0:00:00.00,0:00:00.40," in dialogues[0]
    assert "TUKANG" in dialogues[1]
    assert "BOHONG" in dialogues[2]


def test_transcribe_to_ass_supports_viral_style(tmp_path: Path) -> None:
    media = tmp_path / "audio.wav"
    media.write_bytes(b"RIFF")
    out_ass = tmp_path / "viral.ass"

    fake_segment = SimpleNamespace(
        start=0.0,
        end=0.8,
        words=[
            SimpleNamespace(word="mulai", start=0.0, end=0.4),
            SimpleNamespace(word="sekarang", start=0.4, end=0.8),
        ],
    )

    class FakeModel:
        def transcribe(self, path: str, **kwargs):
            return [fake_segment], SimpleNamespace(language="id")

    result = transcribe_to_ass(
        media,
        out_ass,
        style="viral",
        model_factory=lambda **_: FakeModel(),
    )
    assert result == out_ass
    text = out_ass.read_text(encoding="utf-8")
    assert "ViralWord" in text
    assert "MULAI" in text
    assert "SEKARANG" in text


def test_segments_roundtrip_and_write_ass(tmp_path: Path) -> None:
    from worker.media.subtitle import (
        SubtitleSegment,
        WordTiming,
        dicts_to_segments,
        segments_to_dicts,
        write_ass_from_segments,
    )

    segs = [
        SubtitleSegment(
            start=0.1,
            end=1.2,
            words=[
                WordTiming(word="Halo", start=0.1, end=0.5),
                WordTiming(word="dunia{test}", start=0.6, end=1.2),
            ],
        )
    ]
    serialized = segments_to_dicts(segs)
    assert serialized == [
        {
            "start": 0.1,
            "end": 1.2,
            "words": [
                {"word": "Halo", "start": 0.1, "end": 0.5},
                {"word": "dunia{test}", "start": 0.6, "end": 1.2},
            ],
        }
    ]
    restored = dicts_to_segments(serialized)
    assert restored == segs

    ass_out = tmp_path / "out.ass"
    written = write_ass_from_segments(restored, ass_out, style="viral")
    assert written == ass_out
    content = ass_out.read_text(encoding="utf-8")
    assert "Dialogue:" in content
    assert r"DUNIA\{TEST\}" in content


def test_strip_subtitle_punctuation_smart_rules() -> None:
    from worker.media.subtitle import strip_subtitle_punctuation

    assert strip_subtitle_punctuation("Halo,") == "Halo"
    assert strip_subtitle_punctuation("dunia!") == "dunia"
    assert strip_subtitle_punctuation("apa?") == "apa"
    assert strip_subtitle_punctuation('"serius..."') == "serius"
    assert strip_subtitle_punctuation("(banget);") == "banget"
    assert strip_subtitle_punctuation("—") == ""
    assert strip_subtitle_punctuation("...") == ""
    assert strip_subtitle_punctuation("don't") == "don't"
    assert strip_subtitle_punctuation("jum'at,") == "jum'at"
    assert strip_subtitle_punctuation("sehari-hari.") == "sehari-hari"
    assert strip_subtitle_punctuation("3.5") == "3.5"
    assert strip_subtitle_punctuation("1.000,") == "1.000"
    assert strip_subtitle_punctuation("1,000.") == "1,000"
    assert strip_subtitle_punctuation("10:30!") == "10:30"
    assert strip_subtitle_punctuation("100%!") == "100%"
    assert strip_subtitle_punctuation("$50.") == "$50"
    assert strip_subtitle_punctuation("dunia{test}") == "dunia{test}"


def test_build_viral_single_word_ass_strips_punctuation_and_skips_empty_tokens() -> None:
    segments = [
        SubtitleSegment(
            start=0.0,
            end=2.0,
            words=[
                WordTiming(word="Halo,", start=0.0, end=0.4),
                WordTiming(word="...", start=0.4, end=0.6),
                WordTiming(word="don't", start=0.6, end=1.0),
                WordTiming(word="sehari-hari!", start=1.0, end=1.5),
                WordTiming(word="—", start=1.5, end=1.7),
                WordTiming(word="1.000%", start=1.7, end=2.0),
            ],
        )
    ]

    ass = build_viral_single_word_ass(segments)
    dialogues = [line for line in ass.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogues) == 4
    assert dialogues[0].endswith("}HALO")
    assert dialogues[1].endswith("}DON'T")
    assert dialogues[2].endswith("}SEHARI-HARI")
    assert dialogues[3].endswith("}1.000%")


def test_build_karaoke_ass_strips_punctuation_and_skips_empty_tokens() -> None:
    segments = [
        SubtitleSegment(
            start=0.0,
            end=2.0,
            words=[
                WordTiming(word='"Halo,', start=0.0, end=0.5),
                WordTiming(word="...", start=0.5, end=0.7),
                WordTiming(word="don't", start=0.7, end=1.2),
                WordTiming(word="sehari-hari!", start=1.2, end=2.0),
            ],
        )
    ]

    ass = build_karaoke_ass(segments)
    dialogues = [line for line in ass.splitlines() if line.startswith("Dialogue:")]
    assert len(dialogues) == 1
    text = dialogues[0].split(",", 9)[9]
    assert text == r"{\kf50}Halo {\kf50}don't {\kf80}sehari-hari"


def test_transcribe_segments_loads_pcm16_wav_as_float32_array_bypassing_pyav(tmp_path: Path) -> None:
    import struct
    import wave

    import numpy as np

    from worker.media.subtitle import transcribe_segments

    wav_path = tmp_path / "pcm16.wav"
    samples = [0, 16384, -16384, 32767, -32768]
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(struct.pack("<" + "h" * len(samples), *samples))

    seen_inputs: list[object] = []

    class FakeModel:
        def transcribe(self, audio_input, **kwargs):
            seen_inputs.append(audio_input)
            return [], SimpleNamespace(language="id")

    transcribe_segments(wav_path, model_factory=lambda **_: FakeModel())
    assert len(seen_inputs) == 1
    arr = seen_inputs[0]
    assert isinstance(arr, np.ndarray)
    assert arr.dtype == np.float32
    assert arr.shape == (len(samples),)
    assert float(np.max(arr)) <= 1.0
    assert float(np.min(arr)) >= -1.0
    assert abs(float(arr[1]) - 0.5) < 1e-4


def test_generate_clip_subtitles_with_segments_logs_exception_to_stderr(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    import worker.media.subtitle as sub_mod

    src = tmp_path / "src.mp4"
    src.write_bytes(b"video")
    work = tmp_path / "work"
    work.mkdir()

    monkeypatch.setattr(sub_mod, "extract_clip_audio", lambda *a, **kw: work / "audio.wav")

    def boom(*a, **kw):
        raise TypeError("open() got an unexpected keyword argument 'metadata_errors'")

    monkeypatch.setattr(sub_mod, "transcribe_segments", boom)

    ass_path, segs = sub_mod.generate_clip_subtitles_with_segments(
        src,
        work,
        clip_start_sec=0.0,
        clip_end_sec=10.0,
    )
    assert ass_path is None
    assert segs == []
    err = capsys.readouterr().err
    assert "[subtitle] Warning:" in err
    assert "TypeError" in err
    assert "metadata_errors" in err
