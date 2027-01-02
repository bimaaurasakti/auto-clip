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


def test_download_clip_segment_retries_without_invalid_cookies_and_succeeds(tmp_path: Path) -> None:
    cookies_file = tmp_path / "yt_cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc\n", encoding="utf-8")
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if "--cookies" in cmd:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr=(
                    "WARNING: [youtube] The provided YouTube account cookies are no longer valid. "
                    "They have likely been rotated in the browser as a security measure.\n"
                    "ERROR: [youtube] tQXX-npOeUY: Sign in to confirm you’re not a bot."
                ),
            )
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, buf_start, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=tQXX-npOeUY",
        start_sec=10.0,
        end_sec=40.0,
        output_dir=tmp_path,
        padding_sec=5.0,
        cookies_path=cookies_file,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert buf_start == 5.0
    assert len(calls) == 2
    assert "--cookies" in calls[0]
    assert "--cookies" not in calls[1]
    assert "--extractor-args" in calls[1]


def test_download_clip_segment_raises_actionable_bot_block_when_cookies_rotated_and_retry_blocked(
    tmp_path: Path,
) -> None:
    cookies_file = tmp_path / "yt_cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if "--cookies" in cmd:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr=(
                    "WARNING: [youtube] The provided YouTube account cookies are no longer valid.\n"
                    "ERROR: [youtube] tQXX-npOeUY: Sign in to confirm you're not a bot."
                ),
            )
        return SimpleNamespace(
            returncode=1,
            stdout="",
            stderr="ERROR: [youtube] tQXX-npOeUY: Sign in to confirm you're not a bot.",
        )

    with pytest.raises(BotBlockError) as exc_info:
        download_clip_segment(
            "https://www.youtube.com/watch?v=tQXX-npOeUY",
            start_sec=10.0,
            end_sec=40.0,
            output_dir=tmp_path,
            cookies_path=cookies_file,
            run_cmd=fake_run,
        )

    msg = str(exc_info.value)
    assert "YOUTUBE_COOKIES_TXT" in msg
    assert "Incognito" in msg
    assert len(calls) == 2


def test_download_clip_segment_passes_proxy_from_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("YT_DLP_PROXY", "http://user:pass@proxy.example.com:8080")
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, _, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=10.0,
        end_sec=20.0,
        output_dir=tmp_path,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert "--proxy" in calls[0]
    proxy_idx = calls[0].index("--proxy")
    assert calls[0][proxy_idx + 1] == "http://user:pass@proxy.example.com:8080"


def test_fetch_video_context_retries_without_invalid_cookies_and_passes_proxy(
    tmp_path: Path,
) -> None:
    cookies_file = tmp_path / "yt_cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if "--dump-json" in cmd and "--cookies" in cmd:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr=(
                    "WARNING: [youtube] The provided YouTube account cookies are no longer valid.\n"
                    "ERROR: Sign in to confirm you're not a bot."
                ),
            )
        if "--dump-json" in cmd:
            payload = {"title": "Demo Video", "description": "Desc", "duration": 120}
            return SimpleNamespace(returncode=0, stdout=json.dumps(payload) + "\n", stderr="")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    ctx = fetch_video_context(
        "https://www.youtube.com/watch?v=abc",
        cookies_path=cookies_file,
        work_dir=tmp_path,
        proxy_url="socks5://127.0.0.1:9050",
        run_cmd=fake_run,
    )

    assert ctx.title == "Demo Video"
    assert "--proxy" in calls[0]
    assert "--cookies" in calls[0]
    assert "--cookies" not in calls[1]


def test_download_clip_segment_passes_pot_base_url_from_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("YT_DLP_POT_BASE_URL", "http://127.0.0.1:4416")
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, _, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=10.0,
        end_sec=20.0,
        output_dir=tmp_path,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert "--extractor-args" in calls[0]
    pot_idx = calls[0].index("--extractor-args")
    assert calls[0][pot_idx + 1] == "youtubepot-bgutilhttp:base_url=http://127.0.0.1:4416"


def test_download_clip_segment_retries_with_alt_player_client_on_http_403(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if len(calls) == 1:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr="ERROR: unable to download video data: HTTP Error 403: Forbidden",
            )
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, _, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=10.0,
        end_sec=20.0,
        output_dir=tmp_path,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert len(calls) == 2
    assert "--download-sections" in calls[1]
    assert "--extractor-args" in calls[1]
    ea_idx = calls[1].index("--extractor-args")
    assert calls[1][ea_idx + 1] == "youtube:player_client=android_vr,tv,web"
    assert "[downloader] Warning:" in capsys.readouterr().err


def test_download_clip_segment_logs_segment_stderr_before_full_fallback(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if "--download-sections" in cmd:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr="ERROR: section download timed out",
            )
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-full-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, _, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=10.0,
        end_sec=20.0,
        output_dir=tmp_path,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert len(calls) == 2
    err = capsys.readouterr().err
    assert "[downloader] Warning:" in err
    assert "section download timed out" in err


def test_download_clip_segment_retries_with_alt_player_client_on_bot_block_and_succeeds(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if len(calls) == 1:
            return SimpleNamespace(
                returncode=1,
                stdout="",
                stderr=(
                    "WARNING: [youtube] abc: Unable to download webpage: HTTP Error 429: Too Many Requests\n"
                    "ERROR: [youtube] abc: Sign in to confirm you're not a bot."
                ),
            )
        out_idx = cmd.index("-o") + 1
        out_path = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        out_path.write_bytes(b"fake-mp4")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    path, buf_start, _ = download_clip_segment(
        "https://www.youtube.com/watch?v=abc",
        start_sec=10.0,
        end_sec=20.0,
        output_dir=tmp_path,
        padding_sec=5.0,
        run_cmd=fake_run,
    )

    assert path.exists()
    assert buf_start == 5.0
    assert len(calls) == 2
    assert "--download-sections" in calls[1]
    assert "--extractor-args" in calls[1]
    ea_idx = calls[1].index("--extractor-args")
    assert calls[1][ea_idx + 1] == "youtube:player_client=android_vr,tv,web"
    assert "[downloader] Warning:" in capsys.readouterr().err


def test_download_clip_segment_raises_bot_block_after_alt_player_client_fails(
    tmp_path: Path,
) -> None:
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        return SimpleNamespace(
            returncode=1,
            stdout="",
            stderr=(
                "WARNING: [youtube] abc: Unable to download webpage: HTTP Error 429: Too Many Requests\n"
                "ERROR: [youtube] abc: Sign in to confirm you're not a bot."
            ),
        )

    with pytest.raises(BotBlockError) as exc_info:
        download_clip_segment(
            "https://www.youtube.com/watch?v=abc",
            start_sec=10.0,
            end_sec=20.0,
            output_dir=tmp_path,
            run_cmd=fake_run,
        )

    assert len(calls) == 2
    assert "YOUTUBE_COOKIES_TXT" in str(exc_info.value)


