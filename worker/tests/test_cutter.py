from pathlib import Path
from types import SimpleNamespace
import pytest

from worker.media.cutter import (
    MediaRenderError,
    build_fade_filter,
    build_hook_banner_filter,
    build_push_in_zoom_filter,
    build_render_filter_chain,
    build_vertical_crop_filter,
    build_watermark_filter,
    cut_and_crop_clip,
    escape_ffmpeg_drawtext,
    escape_ffmpeg_filter_path,
)
from worker.media.face_tracker import FramingPlan


def test_build_vertical_crop_filter_supports_landscape_and_portrait() -> None:
    vf = build_vertical_crop_filter()
    assert "1080:1920" in vf
    assert "crop=" in vf


def test_cut_and_crop_clip_computes_relative_seek_and_invokes_ffmpeg(tmp_path: Path) -> None:
    src = tmp_path / "source.mp4"
    src.write_bytes(b"video")
    out = tmp_path / "out" / "clip_1.mp4"
    captured: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured.append(cmd)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"rendered")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    result = cut_and_crop_clip(
        src,
        out,
        clip_start_sec=60.0,
        clip_end_sec=95.0,
        source_offset_sec=55.0,
        run_cmd=fake_run,
    )

    assert result == out
    cmd = captured[0]
    assert "-ss" in cmd and cmd[cmd.index("-ss") + 1] == "5.000"
    assert "-t" in cmd and cmd[cmd.index("-t") + 1] == "35.000"
    assert "-c:v" in cmd and "libx264" in cmd


def test_cut_and_crop_clip_raises_on_ffmpeg_failure(tmp_path: Path) -> None:
    src = tmp_path / "source.mp4"
    src.write_bytes(b"video")

    def fail_run(*args, **kwargs):
        return SimpleNamespace(returncode=1, stdout="", stderr="ffmpeg error")

    with pytest.raises(MediaRenderError):
        cut_and_crop_clip(
            src,
            tmp_path / "out.mp4",
            clip_start_sec=10.0,
            clip_end_sec=30.0,
            run_cmd=fail_run,
        )


def test_build_render_filter_chain_includes_hook_banner_watermark_and_ass(tmp_path: Path) -> None:
    ass_file = tmp_path / "sub:1.ass"
    ass_file.write_text("[Script Info]\n", encoding="utf-8")

    chain = build_render_filter_chain(
        hook_text="Rahasia 99% orang gagal di sini!",
        hook_duration_sec=4.0,
        watermark_text="@AutoClip",
        ass_path=ass_file,
    )
    assert "crop=" in chain
    assert "drawtext=" in chain
    assert "between(t,0,4.00)" in chain
    assert "@AutoClip" in chain
    assert "ass='" in chain


def test_escape_ffmpeg_drawtext_and_path() -> None:
    escaped = escape_ffmpeg_drawtext("100%: Don't stop, go!")
    assert r"\:" in escaped
    assert r"\'" in escaped
    assert r"\%" in escaped
    assert r"\," in escaped

    win_path = Path("C:/tmp/my:sub'1.ass")
    escaped_path = escape_ffmpeg_filter_path(win_path)
    assert "\\" not in escaped_path or r"\:" in escaped_path or r"\'" in escaped_path
    assert "C\\:" in escaped_path


def test_build_hook_and_watermark_filters_skip_empty_text() -> None:
    assert build_hook_banner_filter("   ") is None
    assert build_watermark_filter("") is None


def test_cut_and_crop_clip_passes_hook_watermark_and_ass_to_ffmpeg(tmp_path: Path) -> None:
    src = tmp_path / "source.mp4"
    src.write_bytes(b"video")
    ass_file = tmp_path / "clip.ass"
    ass_file.write_text("[Script Info]\n", encoding="utf-8")
    out = tmp_path / "out.mp4"
    captured: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured.append(cmd)
        out.write_bytes(b"rendered")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    cut_and_crop_clip(
        src,
        out,
        clip_start_sec=10.0,
        clip_end_sec=40.0,
        hook_text="Kenapa ini viral?",
        hook_duration_sec=3.5,
        watermark_text="@AutoClip",
        ass_path=ass_file,
        run_cmd=fake_run,
    )

    vf = captured[0][captured[0].index("-vf") + 1]
    assert "between(t,0,3.50)" in vf
    assert "@AutoClip" in vf
    assert "ass='" in vf


def test_cut_and_crop_clip_supports_single_speaker_and_split_screen_framing(tmp_path: Path) -> None:
    src = tmp_path / "source.mp4"
    src.write_bytes(b"video")
    out_single = tmp_path / "single.mp4"
    out_split = tmp_path / "split.mp4"
    captured: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured.append(cmd)
        Path(cmd[-1]).write_bytes(b"rendered")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    single_plan = FramingPlan(
        mode="single_speaker",
        source_width=1920,
        source_height=1080,
        keyframes=((0.0, 0.25), (3.0, 0.75)),
        samples_analyzed=6,
    )
    cut_and_crop_clip(
        src,
        out_single,
        clip_start_sec=10.0,
        clip_end_sec=20.0,
        framing_plan=single_plan,
        run_cmd=fake_run,
    )
    assert "-vf" in captured[0]
    assert "if(lt(t," in captured[0][captured[0].index("-vf") + 1]

    split_plan = FramingPlan(
        mode="split_screen",
        source_width=1920,
        source_height=1080,
        top_speaker=(0.22, 0.4),
        bottom_speaker=(0.78, 0.4),
        samples_analyzed=6,
    )
    cut_and_crop_clip(
        src,
        out_split,
        clip_start_sec=10.0,
        clip_end_sec=20.0,
        hook_text="Debat Panas!",
        watermark_text="@AutoClip",
        framing_plan=split_plan,
        run_cmd=fake_run,
    )
    split_cmd = captured[1]
    assert "-filter_complex" in split_cmd
    assert "-vf" not in split_cmd
    fc = split_cmd[split_cmd.index("-filter_complex") + 1]
    assert "vstack=inputs=2[stacked]" in fc
    assert "Debat Panas!" in fc
    assert "[vout]" in split_cmd
    assert "0:a?" in split_cmd


def test_build_hook_banner_filter_avoids_literal_newlines_for_multiline_text() -> None:
    banner = build_hook_banner_filter(
        "Dari Bangun Tidur Sampai Tidur Lagi, Semua Produknya Ada Sahamnya!",
        duration_sec=4.0,
    )
    assert banner is not None
    assert "\n" not in banner
    assert banner.count("drawtext=") == 3
    assert "y=160:" in banner
    assert "y=228:" in banner
    assert "y=296:" in banner


def test_push_in_zoom_fade_and_minimalist_mode_in_cut_and_crop_clip(tmp_path: Path) -> None:
    zoom_f = build_push_in_zoom_filter(27.0)
    assert zoom_f is not None
    assert "zoompan=" in zoom_f
    assert "fps=30" in zoom_f
    assert "1080x1920" in zoom_f

    fade_f = build_fade_filter(27.0)
    assert fade_f is not None
    assert "fade=t=in:st=0:d=0.45" in fade_f
    assert "fade=t=out:st=26.45:d=0.55" in fade_f

    src = tmp_path / "source.mp4"
    src.write_bytes(b"video")
    out = tmp_path / "minimal.mp4"
    captured: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured.append(cmd)
        out.write_bytes(b"rendered")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    cut_and_crop_clip(
        src,
        out,
        clip_start_sec=0.0,
        clip_end_sec=27.0,
        hook_text="Should stay hidden in minimalist mode",
        enable_hook_banner=False,
        enable_camera_zoom=True,
        enable_fade=True,
        run_cmd=fake_run,
    )
    cmd = captured[0]
    vf = cmd[cmd.index("-vf") + 1]
    assert "Should stay hidden" not in vf
    assert "zoompan=" in vf
    assert "fade=t=in" in vf
    assert "fade=t=out" in vf
    assert "-af" in cmd and "aresample=async=1" in cmd


def test_burn_subtitles_onto_clip_copies_audio_and_burns_ass(tmp_path: Path) -> None:
    import subprocess
    from worker.media.cutter import burn_subtitles_onto_clip

    clean_mp4 = tmp_path / "clean.mp4"
    clean_mp4.write_bytes(b"clean")
    ass_file = tmp_path / "sub.ass"
    ass_file.write_text("[Script Info]\n", encoding="utf-8")
    out_mp4 = tmp_path / "final.mp4"
    captured_cmds: list[list[str]] = []

    def fake_run(cmd, **_kwargs):
        captured_cmds.append(cmd)
        out_mp4.write_bytes(b"final")
        return subprocess.CompletedProcess(cmd, 0, "", "")

    res = burn_subtitles_onto_clip(clean_mp4, out_mp4, ass_file, run_cmd=fake_run)
    assert res == out_mp4
    assert len(captured_cmds) == 1
    cmd = captured_cmds[0]
    assert "-c:a" in cmd and "copy" in cmd
    assert any("ass=" in arg for arg in cmd)


def test_drawtext_filters_include_escaped_fontfile_when_provided(tmp_path: Path) -> None:
    from worker.media.cutter import build_hook_banner_filter, build_watermark_filter

    fake_font = tmp_path / "arial.ttf"
    fake_font.write_bytes(b"font")

    wm = build_watermark_filter("@AutoClip", fontfile=fake_font)
    assert wm is not None
    assert "fontfile='" in wm
    assert "arial.ttf" in wm

    hook = build_hook_banner_filter("Judul Hook", fontfile=fake_font)
    assert hook is not None
    assert "fontfile='" in hook
    assert "arial.ttf" in hook


def test_resolve_cover_timestamp_ms_picks_first_post_fade_word_and_clamps() -> None:
    from worker.media.cutter import resolve_cover_timestamp_ms

    segments = [
        {
            "start": 0.1,
            "end": 1.4,
            "words": [
                {"word": "BISA", "start": 0.1, "end": 0.5},
                {"word": "CUAN", "start": 0.85, "end": 1.4},
            ],
        }
    ]
    assert resolve_cover_timestamp_ms(segments, clip_duration_sec=10.0) == 850
    assert resolve_cover_timestamp_ms([], clip_duration_sec=10.0) == 1000
    assert resolve_cover_timestamp_ms([], clip_duration_sec=0.6) == 500


def test_extract_thumbnail_frame_invokes_ffmpeg_with_seek_and_jpeg_flags(tmp_path: Path) -> None:
    import subprocess
    from worker.media.cutter import extract_thumbnail_frame

    mp4 = tmp_path / "clip.mp4"
    mp4.write_bytes(b"mp4")
    thumb = tmp_path / "thumb.jpg"
    captured: list[list[str]] = []

    def fake_run(cmd, **_kwargs):
        captured.append(cmd)
        thumb.write_bytes(b"\xff\xd8\xff")
        return subprocess.CompletedProcess(cmd, 0, "", "")

    res = extract_thumbnail_frame(mp4, thumb, timestamp_ms=1250, run_cmd=fake_run)
    assert res == thumb
    assert len(captured) == 1
    cmd = captured[0]
    assert cmd[cmd.index("-ss") + 1] == "1.250"
    assert "-frames:v" in cmd and cmd[cmd.index("-frames:v") + 1] == "1"
    assert str(thumb) == cmd[-1]
