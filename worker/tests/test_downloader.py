import json
from pathlib import Path
from types import SimpleNamespace
import pytest

from worker.media.downloader import (
    BotBlockError,
    download_clip_segment,
    extract_youtube_video_id,
    fetch_video_context,
    parse_vtt_to_text,
)


def test_extract_youtube_video_id_formats() -> None:
    assert extract_youtube_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10") == "dQw4w9WgXcQ"
    assert extract_youtube_video_id("https://youtu.be/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert extract_youtube_video_id("https://www.youtube.com/shorts/abc123XYZ") == "abc123XYZ"


def test_parse_vtt_to_text_strips_headers_and_duplicates() -> None:
    vtt = """WEBVTT
Kind: captions

00:00:01.000 --> 00:00:03.000
Halo semuanya

00:00:03.000 --> 00:00:05.000
<00:00:03.200><c>Hari ini</c> kita bahas AI
"""
    parsed = parse_vtt_to_text(vtt)
    assert "[00:00:01] Halo semuanya" in parsed
    assert "[00:00:03] Hari ini kita bahas AI" in parsed


def test_fetch_video_context_raises_bot_block_on_sign_in_prompt(tmp_path: Path) -> None:
    def fake_run(*args, **kwargs):
        return SimpleNamespace(
            returncode=1,
            stdout="",
            stderr="ERROR: Sign in to confirm you're not a bot",
        )

    with pytest.raises(BotBlockError):
        fetch_video_context("https://www.youtube.com/watch?v=abc", run_cmd=fake_run, work_dir=tmp_path)


def test_download_clip_segment_uses_sections_and_falls_back_to_full(tmp_path: Path) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if "--download-sections" in cmd:
            return SimpleNamespace(returncode=1, stdout="", stderr="section failed")
        # Simulate fallback full download creating the expected file
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, buf_start, buf_end = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=60.0,
        end_sec=90.0,
        output_dir=tmp_path,
        padding_sec=5.0,
        run_cmd=fake_run,
    )

    assert len(calls) == 2
    assert "--download-sections" in calls[0]
    assert "*55.0-95.0" in calls[0]
    assert "--download-sections" not in calls[1]
    assert path.exists()
    # When full fallback is used, buffered start is 0.0 (offset = original start_sec)
    assert buf_start == 0.0
