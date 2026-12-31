from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from worker.media.face_tracker import (
    FaceBox,
    FrameFaceSample,
    FramingPlan,
    analyze_clip_framing,
    analyze_clip_framing_best_effort,
    build_framing_plan,
    build_single_speaker_crop_filter,
    build_split_screen_filter_complex,
    compress_keyframes,
    sample_video_faces,
    smooth_center_track,
)


def test_build_framing_plan_handles_portrait_and_empty_samples() -> None:
    portrait = build_framing_plan(
        [FrameFaceSample(0.0, (FaceBox(0.3, 0.2, 0.3, 0.4, 0.9),))],
        source_width=1080,
        source_height=1920,
    )
    assert portrait.mode == "center_crop"

    empty = build_framing_plan([], source_width=1920, source_height=1080)
    assert empty.mode == "center_crop"


def test_single_speaker_tracking_and_crop_filter_stationary_and_pan() -> None:
    stationary_samples = [
        FrameFaceSample(t, (FaceBox(0.70, 0.25, 0.14, 0.25, 0.95),))
        for t in (0.0, 1.0, 2.0, 3.0)
    ]
    stationary_plan = build_framing_plan(stationary_samples, source_width=1920, source_height=1080)
    assert stationary_plan.mode == "single_speaker"
    static_vf = build_single_speaker_crop_filter(stationary_plan)
    assert static_vf.startswith("crop=606:1080:") or static_vf.startswith("crop=608:1080:")
    assert "if(" not in static_vf
    assert "scale=1080:1920" in static_vf

    moving_samples = [
        FrameFaceSample(0.0, (FaceBox(0.15, 0.25, 0.14, 0.25, 0.95),)),
        FrameFaceSample(1.5, (FaceBox(0.45, 0.25, 0.14, 0.25, 0.95),)),
        FrameFaceSample(3.0, (FaceBox(0.75, 0.25, 0.14, 0.25, 0.95),)),
        FrameFaceSample(4.5, (FaceBox(0.78, 0.25, 0.14, 0.25, 0.95),)),
    ]
    moving_plan = build_framing_plan(moving_samples, source_width=1920, source_height=1080)
    assert moving_plan.mode == "single_speaker"
    assert len(moving_plan.keyframes) >= 2
    pan_vf = build_single_speaker_crop_filter(moving_plan)
    assert "if(lt(t," in pan_vf
    assert "max(0,min(" in pan_vf
    assert "scale=1080:1920" in pan_vf


def test_split_screen_detection_and_filter_complex() -> None:
    samples = [
        FrameFaceSample(
            t,
            (
                FaceBox(0.14, 0.25, 0.15, 0.28, 0.92),
                FaceBox(0.70, 0.28, 0.15, 0.28, 0.91),
            ),
        )
        for t in (0.0, 0.5, 1.0, 1.5, 2.0)
    ]
    plan = build_framing_plan(samples, source_width=1920, source_height=1080)
    assert plan.mode == "split_screen"
    assert plan.top_speaker is not None and plan.top_speaker[0] < 0.35
    assert plan.bottom_speaker is not None and plan.bottom_speaker[0] > 0.65

    fc = build_split_screen_filter_complex(
        plan,
        hook_filter="drawtext=text='Hook'",
        watermark_filter="drawtext=text='@AutoClip'",
        ass_filter="ass='sub.ass'",
    )
    assert "[0:v]split=2[top_src][bot_src]" in fc
    assert "scale=1080:960" in fc
    assert "[top][bot]vstack=inputs=2[stacked]" in fc
    assert "drawtext=text='Hook'" in fc
    assert "ass='sub.ass'" in fc
    assert fc.endswith("[vout]")

    fc_plain = build_split_screen_filter_complex(plan)
    assert fc_plain.endswith("[vout]")
    assert "[stacked]" not in fc_plain


def test_smooth_and_compress_keyframes_caps_count() -> None:
    raw = [(float(i) * 0.5, 0.1 + (i % 5) * 0.18) for i in range(60)]
    smoothed = smooth_center_track(raw, alpha=0.3, deadzone=0.02)
    assert len(smoothed) == 60
    compressed = compress_keyframes(smoothed, min_delta_x=0.02, min_interval_sec=0.4, max_keyframes=12)
    assert len(compressed) <= 12
    assert compressed[0][0] == 0.0
    assert compressed[-1][0] == raw[-1][0]


class _FakeFrame:
    def __init__(self, width: int, height: int) -> None:
        self.shape = (height, width, 3)


class _FakeCapture:
    def __init__(self, total_frames: int, *, width: int = 1920, height: int = 1080, fps: float = 30.0) -> None:
        self.total_frames = total_frames
        self.width = width
        self.height = height
        self.fps = fps
        self.pos = 0
        self.released = False
        self.grab_calls = 0
        self.retrieve_calls = 0
        self.set_calls: list[tuple[int, float]] = []

    def isOpened(self) -> bool:
        return True

    def get(self, prop: int) -> float:
        if prop == 3:
            return float(self.width)
        if prop == 4:
            return float(self.height)
        if prop == 5:
            return self.fps
        return 0.0

    def set(self, prop: int, val: float) -> bool:
        self.set_calls.append((prop, val))
        return True

    def grab(self) -> bool:
        self.grab_calls += 1
        if self.pos >= self.total_frames:
            return False
        self.pos += 1
        return True

    def retrieve(self):
        self.retrieve_calls += 1
        return True, _FakeFrame(self.width, self.height)

    def release(self) -> None:
        self.released = True


def test_sample_video_faces_streams_with_bounded_samples_and_releases_on_error(tmp_path: Path) -> None:
    video = tmp_path / "seg.mp4"
    video.write_bytes(b"fake")
    cap = _FakeCapture(total_frames=300, width=1920, height=1080, fps=30.0)
    resized_widths: list[int] = []
    detector_closed = {"closed": False}

    fake_cv2 = SimpleNamespace(
        CAP_PROP_FRAME_WIDTH=3,
        CAP_PROP_FRAME_HEIGHT=4,
        CAP_PROP_FPS=5,
        CAP_PROP_POS_MSEC=0,
        VideoCapture=lambda _path: cap,
        resize=lambda frame, size: (resized_widths.append(size[0]) or _FakeFrame(size[0], size[1])),
    )

    def fake_factory(_cv2):
        def detect(_frame):
            return [FaceBox(0.4, 0.2, 0.15, 0.25, 0.95)]

        def close():
            detector_closed["closed"] = True

        return detect, close

    plan = analyze_clip_framing(
        video,
        clip_start_sec=10.0,
        clip_end_sec=20.0,
        source_offset_sec=5.0,
        sample_fps=2.0,
        analysis_width=480,
        max_samples=8,
        detector_factory=fake_factory,
        cv2_module=fake_cv2,
    )

    assert cap.released is True
    assert detector_closed["closed"] is True
    assert cap.set_calls == [(0, 5000.0)]
    assert plan.samples_analyzed == 8
    assert cap.retrieve_calls == 8
    assert all(w == 480 for w in resized_widths)
    assert plan.mode == "single_speaker"

    # Best-effort degrades to None on failure or when disabled
    assert analyze_clip_framing_best_effort(
        video,
        clip_start_sec=0.0,
        clip_end_sec=5.0,
        enabled=False,
    ) is None

    def boom(*_a, **_k):
        raise RuntimeError("cv2 broken")

    assert analyze_clip_framing_best_effort(
        video,
        clip_start_sec=0.0,
        clip_end_sec=5.0,
        enabled=True,
        analyzer_fn=boom,
    ) is None


def test_analyze_clip_framing_best_effort_logs_error_to_stderr(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    video = tmp_path / "src.mp4"
    video.write_bytes(b"fake")

    def boom(*_a, **_k):
        raise AttributeError("module 'cv2' has no attribute 'CascadeClassifier'")

    result = analyze_clip_framing_best_effort(
        video,
        clip_start_sec=0.0,
        clip_end_sec=5.0,
        enabled=True,
        analyzer_fn=boom,
    )
    assert result is None
    err = capsys.readouterr().err
    assert "[face_tracker] Warning:" in err
    assert "AttributeError" in err
    assert "CascadeClassifier" in err
