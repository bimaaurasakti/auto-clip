from __future__ import annotations

import re
import subprocess
import sys
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence


class SubtitleError(RuntimeError):
    """Raised when audio extraction or subtitle transcription fails."""


@dataclass(frozen=True)
class WordTiming:
    word: str
    start: float
    end: float


@dataclass(frozen=True)
class SubtitleSegment:
    start: float
    end: float
    words: list[WordTiming]


def format_ass_timestamp(seconds: float) -> str:
    """Format seconds into ASS timestamp H:MM:SS.cc (centiseconds)."""
    clamped = max(0.0, float(seconds))
    total_cs = int(round(clamped * 100))
    hours = total_cs // 360000
    rem = total_cs % 360000
    minutes = rem // 6000
    rem = rem % 6000
    secs = rem // 100
    cs = rem % 100
    return f"{hours}:{minutes:02d}:{secs:02d}.{cs:02d}"


def strip_subtitle_punctuation(text: str) -> str:
    """Remove non-essential punctuation while preserving contractions, hyphens,
    numeric separators, %/$ symbols, and characters used by ASS escaping."""
    raw = text.strip()
    if not raw:
        return ""
    cleaned: list[str] = []
    n = len(raw)
    for i, ch in enumerate(raw):
        prev_ch = raw[i - 1] if i > 0 else ""
        next_ch = raw[i + 1] if i + 1 < n else ""
        if ch.isalnum() or ch.isspace() or ch in {"%", "$", "\\", "{", "}"}:
            cleaned.append(ch)
        elif ch in {"'", "’"} and prev_ch.isalnum() and next_ch.isalnum():
            cleaned.append(ch)
        elif ch == "-" and prev_ch.isalnum() and next_ch.isalnum():
            cleaned.append(ch)
        elif ch in {".", ",", ":"} and prev_ch.isdigit() and next_ch.isdigit():
            cleaned.append(ch)
    return re.sub(r"\s+", " ", "".join(cleaned)).strip()


def escape_ass_text(text: str) -> str:
    """Escape characters with special meaning in ASS dialogue text."""
    return (
        text.replace("\\", r"\\")
        .replace("{", r"\{")
        .replace("}", r"\}")
        .replace("\r\n", " ")
        .replace("\n", " ")
        .strip()
    )


def _chunk_words(
    words: Sequence[WordTiming],
    *,
    max_words_per_line: int = 4,
    max_chars_per_line: int = 28,
) -> list[list[WordTiming]]:
    chunks: list[list[WordTiming]] = []
    current: list[WordTiming] = []
    current_chars = 0

    for word in words:
        clean = strip_subtitle_punctuation(word.word)
        if not clean:
            continue
        projected_chars = current_chars + (1 if current else 0) + len(clean)
        if current and (
            len(current) >= max_words_per_line or projected_chars > max_chars_per_line
        ):
            chunks.append(current)
            current = [word]
            current_chars = len(clean)
        else:
            current.append(word)
            current_chars = projected_chars

    if current:
        chunks.append(current)
    return chunks


def build_karaoke_ass(
    segments: Sequence[SubtitleSegment],
    *,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    font_name: str = "Arial",
    font_size: int = 64,
    primary_color: str = "&H0000FFFF",
    secondary_color: str = "&H00FFFFFF",
    outline_color: str = "&H00000000",
    margin_v: int = 260,
    max_words_per_line: int = 4,
) -> str:
    """Build an ASS subtitle document with word-by-word karaoke (\\kf) highlighting."""
    header = "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            f"PlayResX: {play_res_x}",
            f"PlayResY: {play_res_y}",
            "WrapStyle: 2",
            "ScaledBorderAndShadow: yes",
            "",
            "[V4+ Styles]",
            (
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
                "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
                "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
                "Alignment, MarginL, MarginR, MarginV, Encoding"
            ),
            (
                f"Style: Karaoke,{font_name},{font_size},{primary_color},{secondary_color},"
                f"{outline_color},&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,60,60,{margin_v},1"
            ),
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )

    events: list[str] = []
    for segment in segments:
        chunks = _chunk_words(segment.words, max_words_per_line=max_words_per_line)
        for chunk in chunks:
            line_start = chunk[0].start
            line_end = max(line_start + 0.1, chunk[-1].end)
            karaoke_tokens: list[str] = []
            for word in chunk:
                clean = escape_ass_text(strip_subtitle_punctuation(word.word))
                if not clean:
                    continue
                dur_cs = max(1, int(round(max(0.01, word.end - word.start) * 100)))
                karaoke_tokens.append(f"{{\\kf{dur_cs}}}{clean}")

            if not karaoke_tokens:
                continue

            events.append(
                f"Dialogue: 0,{format_ass_timestamp(line_start)},{format_ass_timestamp(line_end)},"
                f"Karaoke,,0,0,0,,{' '.join(karaoke_tokens)}"
            )

    return header + ("\n" + "\n".join(events) if events else "") + "\n"


def build_viral_single_word_ass(
    segments: Sequence[SubtitleSegment],
    *,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    font_name: str = "Roboto",
    font_size: int = 88,
    primary_color: str = "&H00FFFFFF",
    outline_color: str = "&H64000000",
    shadow_color: str = "&H96000000",
    margin_v: int = 0,
) -> str:
    """Build minimalist 1-word-at-a-time ALL CAPS center-aligned ASS captions.

    Follows docs/viral-editing-playbook.md: pure white bold geometric sans-serif,
    soft dark drop shadow, dead-center alignment (\\an5), and crisp 80ms pop-in.
    """
    header = "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            f"PlayResX: {play_res_x}",
            f"PlayResY: {play_res_y}",
            "WrapStyle: 2",
            "ScaledBorderAndShadow: yes",
            "",
            "[V4+ Styles]",
            (
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
                "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
                "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
                "Alignment, MarginL, MarginR, MarginV, Encoding"
            ),
            (
                f"Style: ViralWord,{font_name},{font_size},{primary_color},{primary_color},"
                f"{outline_color},{shadow_color},-1,0,0,0,100,100,2,0,1,1.5,5,5,80,80,{margin_v},1"
            ),
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )

    flat_words: list[tuple[WordTiming, str]] = []
    for segment in segments:
        for word in segment.words:
            cleaned = strip_subtitle_punctuation(word.word)
            if cleaned:
                flat_words.append((word, cleaned))

    events: list[str] = []
    for idx, (word, cleaned) in enumerate(flat_words):
        clean = escape_ass_text(cleaned).upper()
        if not clean:
            continue
        w_start = max(0.0, float(word.start))
        w_end = max(w_start + 0.04, float(word.end))
        if idx + 1 < len(flat_words):
            next_start = max(0.0, float(flat_words[idx + 1][0].start))
            if next_start > w_start + 0.04 and w_end > next_start:
                w_end = next_start

        events.append(
            f"Dialogue: 0,{format_ass_timestamp(w_start)},{format_ass_timestamp(w_end)},"
            f"ViralWord,,0,0,0,,{{\\fscx92\\fscy92\\t(0,80,\\fscx100\\fscy100)}}{clean}"
        )

    return header + ("\n" + "\n".join(events) if events else "") + "\n"


def extract_clip_audio(
    source_path: Path,
    audio_path: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    run_cmd=subprocess.run,
) -> Path:
    """Extract 16kHz mono WAV audio for the exact trimmed clip window."""
    duration = clip_end_sec - clip_start_sec
    if duration <= 0:
        raise ValueError("clip_end_sec must be greater than clip_start_sec")

    seek_sec = max(0.0, clip_start_sec - source_offset_sec)
    audio_path.parent.mkdir(parents=True, exist_ok=True)

    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{seek_sec:.3f}",
        "-i",
        str(source_path),
        "-t",
        f"{duration:.3f}",
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        "16000",
        "-ac",
        "1",
        str(audio_path),
    ]
    res = run_cmd(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not audio_path.exists():
        raise SubtitleError(f"FFmpeg audio extraction failed: {res.stderr.strip()}")
    return audio_path


def _default_whisper_model_factory(
    *,
    model_size: str,
    device: str,
    compute_type: str,
) -> Any:
    try:
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]
    except ImportError as exc:
        raise SubtitleError(
            "faster-whisper is not installed; install worker/requirements.txt to enable subtitles."
        ) from exc

    return WhisperModel(model_size, device=device, compute_type=compute_type)


def segments_to_dicts(segments: Sequence[SubtitleSegment]) -> list[dict[str, Any]]:
    """Serialize SubtitleSegment objects into JSON-safe dictionaries."""
    return [
        {
            "start": round(float(seg.start), 3),
            "end": round(float(seg.end), 3),
            "words": [
                {
                    "word": w.word,
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                }
                for w in seg.words
                if w.word.strip()
            ],
        }
        for seg in segments
        if seg.words
    ]


def dicts_to_segments(raw_segments: Sequence[dict[str, Any]]) -> list[SubtitleSegment]:
    """Deserialize JSON dictionaries into SubtitleSegment objects."""
    parsed: list[SubtitleSegment] = []
    for item in raw_segments:
        if not isinstance(item, dict):
            continue
        raw_words = item.get("words") or []
        words: list[WordTiming] = []
        for w in raw_words:
            if not isinstance(w, dict):
                continue
            text = str(w.get("word") or "").strip()
            if not text:
                continue
            w_start = max(0.0, float(w.get("start", item.get("start", 0.0))))
            w_end = max(w_start + 0.02, float(w.get("end", w_start + 0.1)))
            words.append(WordTiming(word=text, start=w_start, end=w_end))
        if words:
            seg_start = max(0.0, float(item.get("start", words[0].start)))
            seg_end = max(seg_start + 0.02, float(item.get("end", words[-1].end)))
            parsed.append(SubtitleSegment(start=seg_start, end=seg_end, words=words))
    return parsed


def write_ass_from_segments(
    segments: Sequence[SubtitleSegment],
    output_ass_path: Path,
    *,
    style: str = "viral",
) -> Path | None:
    """Render SubtitleSegment objects to an .ass subtitle file."""
    if not segments:
        return None
    normalized_style = (style or "karaoke").strip().lower()
    if normalized_style == "viral":
        ass_content = build_viral_single_word_ass(segments)
    else:
        ass_content = build_karaoke_ass(segments)
    output_ass_path.parent.mkdir(parents=True, exist_ok=True)
    output_ass_path.write_text(ass_content, encoding="utf-8")
    return output_ass_path


def _load_pcm16_mono_wav_float32(media_path: Path) -> Any | None:
    """Load 16kHz mono 16-bit PCM WAV into a normalized float32 numpy array.

    Bypasses faster-whisper's PyAV decode_audio() path, which crashes on av>=19
    due to the removed `metadata_errors` argument.
    Returns None if the file is not a matching PCM16 mono 16kHz WAV.
    """
    try:
        with wave.open(str(media_path), "rb") as wf:
            if wf.getnchannels() != 1 or wf.getsampwidth() != 2 or wf.getframerate() != 16000:
                return None
            pcm_bytes = wf.readframes(wf.getnframes())
    except (wave.Error, EOFError, OSError):
        return None

    if not pcm_bytes:
        return None

    import numpy as np

    return np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_segments(
    media_path: Path,
    *,
    model_size: str = "small",
    device: str = "cpu",
    compute_type: str = "int8",
    language: str | None = None,
    initial_prompt: str | None = None,
    hotwords: str | None = None,
    model_factory: Callable[..., Any] | None = None,
) -> list[SubtitleSegment]:
    """Transcribe media with faster-whisper word timestamps and return SubtitleSegments."""
    factory = model_factory or _default_whisper_model_factory
    model = factory(model_size=model_size, device=device, compute_type=compute_type)

    transcribe_kwargs: dict[str, Any] = {
        "word_timestamps": True,
        "language": language,
        "vad_filter": True,
    }
    if initial_prompt and initial_prompt.strip():
        transcribe_kwargs["initial_prompt"] = initial_prompt.strip()
    if hotwords and hotwords.strip():
        transcribe_kwargs["hotwords"] = hotwords.strip()

    audio_input = _load_pcm16_mono_wav_float32(media_path)
    raw_segments, _info = model.transcribe(
        audio_input if audio_input is not None else str(media_path),
        **transcribe_kwargs,
    )

    parsed_segments: list[SubtitleSegment] = []
    for seg in raw_segments:
        raw_words = getattr(seg, "words", None) or []
        words: list[WordTiming] = []
        for w in raw_words:
            text = str(getattr(w, "word", "")).strip()
            if not text:
                continue
            w_start = float(getattr(w, "start", getattr(seg, "start", 0.0)))
            w_end = float(getattr(w, "end", w_start + 0.1))
            words.append(WordTiming(word=text, start=w_start, end=max(w_start + 0.02, w_end)))

        if words:
            parsed_segments.append(
                SubtitleSegment(
                    start=float(getattr(seg, "start", words[0].start)),
                    end=float(getattr(seg, "end", words[-1].end)),
                    words=words,
                )
            )
    return parsed_segments


def transcribe_to_ass(
    media_path: Path,
    output_ass_path: Path,
    *,
    model_size: str = "small",
    device: str = "cpu",
    compute_type: str = "int8",
    language: str | None = None,
    style: str = "karaoke",
    model_factory: Callable[..., Any] | None = None,
) -> Path | None:
    """Transcribe media with faster-whisper word timestamps and write an ASS subtitle file."""
    parsed_segments = transcribe_segments(
        media_path,
        model_size=model_size,
        device=device,
        compute_type=compute_type,
        language=language,
        model_factory=model_factory,
    )
    return write_ass_from_segments(parsed_segments, output_ass_path, style=style)


def generate_clip_subtitles_with_segments(
    source_path: Path,
    work_dir: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    enabled: bool = True,
    model_size: str = "small",
    device: str = "cpu",
    compute_type: str = "int8",
    language: str | None = None,
    initial_prompt: str | None = None,
    hotwords: str | None = None,
    style: str = "viral",
    model_factory: Callable[..., Any] | None = None,
) -> tuple[Path | None, list[dict[str, Any]]]:
    """Extract clip audio, transcribe segments, write .ass, and return (ass_path, segments_dicts)."""
    if not enabled:
        return None, []
    try:
        wav_path = work_dir / "audio.wav"
        extract_clip_audio(
            source_path,
            wav_path,
            clip_start_sec=clip_start_sec,
            clip_end_sec=clip_end_sec,
            source_offset_sec=source_offset_sec,
        )
        segments = transcribe_segments(
            wav_path,
            model_size=model_size,
            device=device,
            compute_type=compute_type,
            language=language,
            initial_prompt=initial_prompt,
            hotwords=hotwords,
            model_factory=model_factory,
        )
        if not segments:
            return None, []
        ass_path = work_dir / "subtitles.ass"
        written = write_ass_from_segments(segments, ass_path, style=style)
        return written, segments_to_dicts(segments)
    except Exception as exc:  # noqa: BLE001
        print(
            f"[subtitle] Warning: failed to generate subtitles: {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        return None, []


def generate_clip_subtitles_best_effort(
    source_path: Path,
    work_dir: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    enabled: bool = True,
    model_size: str = "small",
    device: str = "cpu",
    compute_type: str = "int8",
    style: str = "viral",
    subtitle_fn: Callable[..., Path | None] = transcribe_to_ass,
) -> Path | None:
    """Extract clip audio and transcribe .ass subtitles; return None on skip/failure."""
    if not enabled:
        return None
    try:
        wav_path = work_dir / "audio.wav"
        extract_clip_audio(
            source_path,
            wav_path,
            clip_start_sec=clip_start_sec,
            clip_end_sec=clip_end_sec,
            source_offset_sec=source_offset_sec,
        )
        ass_path = work_dir / "subtitles.ass"
        kwargs: dict[str, Any] = {
            "model_size": model_size,
            "device": device,
            "compute_type": compute_type,
        }
        if subtitle_fn is transcribe_to_ass:
            kwargs["style"] = style
        return subtitle_fn(
            wav_path,
            ass_path,
            **kwargs,
        )
    except Exception as exc:  # noqa: BLE001
        print(
            f"[subtitle] Warning: failed to generate subtitles: {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        return None
