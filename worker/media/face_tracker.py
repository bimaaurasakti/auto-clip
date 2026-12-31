from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from statistics import median
import sys
from typing import Any, Literal


@dataclass(frozen=True)
class FaceBox:
    """Normalized [0.0, 1.0] bounding box of a detected face."""

    x: float
    y: float
    width: float
    height: float
    confidence: float = 1.0

    @property
    def cx(self) -> float:
        return self.x + self.width / 2.0

    @property
    def cy(self) -> float:
        return self.y + self.height / 2.0

    @property
    def area(self) -> float:
        return max(0.0, self.width) * max(0.0, self.height)


@dataclass(frozen=True)
class FrameFaceSample:
    """Detected faces at a clip-relative timestamp in seconds."""

    timestamp_sec: float
    faces: tuple[FaceBox, ...]


@dataclass(frozen=True)
class FramingPlan:
    """Computed 9:16 framing strategy for FFmpeg rendering."""

    mode: Literal["center_crop", "single_speaker", "split_screen"]
    source_width: int
    source_height: int
    keyframes: tuple[tuple[float, float], ...] = ()
    top_speaker: tuple[float, float] | None = None
    bottom_speaker: tuple[float, float] | None = None
    samples_analyzed: int = 0


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def _normalize_face_box(box: FaceBox) -> FaceBox | None:
    if box.confidence < 0.5:
        return None
    x0 = _clamp01(box.x)
    y0 = _clamp01(box.y)
    x1 = _clamp01(box.x + box.width)
    y1 = _clamp01(box.y + box.height)
    w = x1 - x0
    h = y1 - y0
    if w <= 0.0 or h <= 0.0 or (w * h) < 0.008:
        return None
    return FaceBox(x=x0, y=y0, width=w, height=h, confidence=box.confidence)


def smooth_center_track(
    points: Sequence[tuple[float, float]],
    *,
    alpha: float = 0.25,
    deadzone: float = 0.04,
) -> list[tuple[float, float]]:
    """Apply deadzone gating and exponential moving average smoothing to (t, cx) points."""
    if not points:
        return []

    ordered = sorted((float(t), _clamp01(cx)) for t, cx in points)
    smoothed: list[tuple[float, float]] = [ordered[0]]
    current_cx = ordered[0][1]

    for t, raw_cx in ordered[1:]:
        if abs(raw_cx - current_cx) < deadzone:
            target_cx = current_cx
        else:
            target_cx = (alpha * raw_cx) + ((1.0 - alpha) * current_cx)
        current_cx = _clamp01(target_cx)
        smoothed.append((t, current_cx))

    return smoothed


def compress_keyframes(
    points: Sequence[tuple[float, float]],
    *,
    min_delta_x: float = 0.03,
    min_interval_sec: float = 0.8,
    max_keyframes: int = 24,
) -> list[tuple[float, float]]:
    """Reduce dense track points to compact keyframes for FFmpeg crop expressions."""
    if not points:
        return []
    if len(points) == 1:
        return [(float(points[0][0]), _clamp01(points[0][1]))]

    ordered = sorted((float(t), _clamp01(cx)) for t, cx in points)
    kept: list[tuple[float, float]] = [ordered[0]]

    for t, cx in ordered[1:-1]:
        prev_t, prev_cx = kept[-1]
        if (t - prev_t) >= min_interval_sec and abs(cx - prev_cx) >= min_delta_x:
            kept.append((t, cx))

    last_t, last_cx = ordered[-1]
    if last_t > kept[-1][0]:
        kept.append((last_t, last_cx))
    elif kept[-1] != ordered[-1]:
        kept[-1] = (last_t, last_cx)

    if max_keyframes >= 2 and len(kept) > max_keyframes:
        step = (len(kept) - 1) / (max_keyframes - 1)
        indices = [round(i * step) for i in range(max_keyframes - 1)] + [len(kept) - 1]
        deduped: list[tuple[float, float]] = []
        for idx in indices:
            pt = kept[idx]
            if not deduped or deduped[-1] != pt:
                deduped.append(pt)
        return deduped

    return kept


def build_framing_plan(
    samples: Sequence[FrameFaceSample],
    *,
    source_width: int,
    source_height: int,
) -> FramingPlan:
    """Choose between center_crop, single_speaker tracking, or split_screen from face samples."""
    if source_width <= 0 or source_height <= 0 or source_width <= source_height:
        return FramingPlan(
            mode="center_crop",
            source_width=max(0, source_width),
            source_height=max(0, source_height),
            samples_analyzed=len(samples),
        )

    cleaned_frames: list[tuple[float, tuple[FaceBox, ...]]] = []
    for sample in samples:
        valid = tuple(
            norm
            for face in sample.faces
            if (norm := _normalize_face_box(face)) is not None
        )
        if valid:
            cleaned_frames.append((max(0.0, float(sample.timestamp_sec)), valid))

    if not cleaned_frames:
        return FramingPlan(
            mode="center_crop",
            source_width=source_width,
            source_height=source_height,
            samples_analyzed=len(samples),
        )

    dual_pairs: list[tuple[FaceBox, FaceBox]] = []
    for _, faces in cleaned_frames:
        big_faces = [f for f in faces if f.area >= 0.012]
        if len(big_faces) < 2:
            continue
        top_two = sorted(big_faces, key=lambda f: f.area, reverse=True)[:2]
        left, right = sorted(top_two, key=lambda f: f.cx)
        if abs(right.cx - left.cx) >= 0.22:
            dual_pairs.append((left, right))

    if len(dual_pairs) >= 2 and (len(dual_pairs) / len(cleaned_frames)) >= 0.35:
        top_cx = float(median([left.cx for left, _ in dual_pairs]))
        top_cy = float(median([left.cy for left, _ in dual_pairs]))
        bot_cx = float(median([right.cx for _, right in dual_pairs]))
        bot_cy = float(median([right.cy for _, right in dual_pairs]))
        return FramingPlan(
            mode="split_screen",
            source_width=source_width,
            source_height=source_height,
            top_speaker=(_clamp01(top_cx), _clamp01(top_cy)),
            bottom_speaker=(_clamp01(bot_cx), _clamp01(bot_cy)),
            samples_analyzed=len(samples),
        )

    raw_track: list[tuple[float, float]] = []
    prev_cx: float | None = None
    for t, faces in cleaned_frames:
        if prev_cx is None or len(faces) == 1:
            chosen = max(faces, key=lambda f: f.area)
        else:
            chosen = max(
                faces,
                key=lambda f: f.area - (0.04 * abs(f.cx - prev_cx)),
            )
        prev_cx = chosen.cx
        raw_track.append((t, chosen.cx))

    smoothed = smooth_center_track(raw_track)
    keyframes = compress_keyframes(smoothed)
    return FramingPlan(
        mode="single_speaker",
        source_width=source_width,
        source_height=source_height,
        keyframes=tuple(keyframes),
        samples_analyzed=len(samples),
    )


def build_single_speaker_crop_filter(plan: FramingPlan) -> str:
    """Build an FFmpeg 9:16 crop+scale filter with static or piecewise-linear pan."""
    src_w = max(2, int(plan.source_width))
    src_h = max(2, int(plan.source_height))
    crop_w = max(2, int(min(src_w, src_h * 9 / 16)) // 2 * 2)
    crop_h = max(2, int(min(src_h, src_w * 16 / 9)) // 2 * 2)
    y = max(0, (src_h - crop_h) // 2)
    max_x = max(0, src_w - crop_w)

    def _cx_to_x(cx: float) -> float:
        return max(0.0, min(float(max_x), (_clamp01(cx) * src_w) - (crop_w / 2.0)))

    if not plan.keyframes:
        static_x = max_x // 2
        return f"crop={crop_w}:{crop_h}:{static_x}:{y},scale=1080:1920:flags=lanczos,setsar=1"

    xs = [_cx_to_x(cx) for _, cx in plan.keyframes]
    cxs = [cx for _, cx in plan.keyframes]
    if len(plan.keyframes) == 1 or (max(cxs) - min(cxs)) < 0.03:
        static_x = int(round(_cx_to_x(float(median(cxs)))))
        return f"crop={crop_w}:{crop_h}:{static_x}:{y},scale=1080:1920:flags=lanczos,setsar=1"

    pts = [(t, _cx_to_x(cx)) for t, cx in plan.keyframes]
    tail = f"{pts[-1][1]:.1f}"
    expr = tail
    for idx in range(len(pts) - 2, -1, -1):
        t0, x0 = pts[idx]
        t1, x1 = pts[idx + 1]
        dt = max(0.05, t1 - t0)
        seg_expr = f"{x0:.1f}+({x1 - x0:.1f})*(t-{t0:.3f})/{dt:.3f}"
        expr = f"if(lt(t,{t1:.3f}),{seg_expr},{expr})"

    first_t, first_x = pts[0]
    if first_t > 0.05:
        expr = f"if(lt(t,{first_t:.3f}),{first_x:.1f},{expr})"
    full_expr = f"max(0,min({max_x},{expr}))"
    return f"crop={crop_w}:{crop_h}:'{full_expr}':{y},scale=1080:1920:flags=lanczos,setsar=1"


def build_split_screen_filter_complex(
    plan: FramingPlan,
    *,
    hook_filter: str | None = None,
    watermark_filter: str | None = None,
    ass_filter: str | None = None,
) -> str:
    """Build an FFmpeg filter_complex graph stacking two 1080x960 speaker crops into 1080x1920."""
    src_w = max(2, int(plan.source_width))
    src_h = max(2, int(plan.source_height))

    pane_w = max(2, int(min(src_w * 0.52, src_h * 9 / 8)) // 2 * 2)
    pane_h = max(2, int(min(src_h, pane_w * 8 / 9)) // 2 * 2)

    top_cx, top_cy = plan.top_speaker or (0.25, 0.45)
    bot_cx, bot_cy = plan.bottom_speaker or (0.75, 0.45)

    max_x = max(0, src_w - pane_w)
    max_y = max(0, src_h - pane_h)

    x_top = max(0, min(max_x, int(round((_clamp01(top_cx) * src_w) - (pane_w / 2.0)))))
    y_top = max(0, min(max_y, int(round((_clamp01(top_cy) * src_h) - (pane_h / 2.0)))))
    x_bot = max(0, min(max_x, int(round((_clamp01(bot_cx) * src_w) - (pane_w / 2.0)))))
    y_bot = max(0, min(max_y, int(round((_clamp01(bot_cy) * src_h) - (pane_h / 2.0)))))

    graph = (
        "[0:v]split=2[top_src][bot_src];"
        f"[top_src]crop={pane_w}:{pane_h}:{x_top}:{y_top},scale=1080:960:flags=lanczos,setsar=1[top];"
        f"[bot_src]crop={pane_w}:{pane_h}:{x_bot}:{y_bot},scale=1080:960:flags=lanczos,setsar=1[bot];"
    )

    post_filters = [f for f in (hook_filter, watermark_filter, ass_filter) if f]
    if post_filters:
        return f"{graph}[top][bot]vstack=inputs=2[stacked];[stacked]{','.join(post_filters)}[vout]"
    return f"{graph}[top][bot]vstack=inputs=2[vout]"


def _create_default_detector(cv2_module: Any) -> tuple[Callable[[Any], list[FaceBox]], Callable[[], None]]:
    """Create a lightweight face detector using MediaPipe with OpenCV Haar Cascade fallback."""
    try:
        import mediapipe as mp  # type: ignore[import-not-found]

        detector = mp.solutions.face_detection.FaceDetection(
            model_selection=1,
            min_detection_confidence=0.5,
        )

        def _detect_mp(bgr_frame: Any) -> list[FaceBox]:
            rgb = cv2_module.cvtColor(bgr_frame, cv2_module.COLOR_BGR2RGB)
            result = detector.process(rgb)
            detections = getattr(result, "detections", None) or []
            boxes: list[FaceBox] = []
            for det in detections:
                rel = det.location_data.relative_bounding_box
                score = float(det.score[0]) if getattr(det, "score", None) else 1.0
                boxes.append(
                    FaceBox(
                        x=float(rel.xmin),
                        y=float(rel.ymin),
                        width=float(rel.width),
                        height=float(rel.height),
                        confidence=score,
                    )
                )
            return boxes

        return _detect_mp, detector.close
    except Exception:  # noqa: BLE001
        cascade_path = str(Path(cv2_module.data.haarcascades) / "haarcascade_frontalface_default.xml")
        cascade = cv2_module.CascadeClassifier(cascade_path)

        def _detect_haar(bgr_frame: Any) -> list[FaceBox]:
            h, w = bgr_frame.shape[:2]
            if w <= 0 or h <= 0:
                return []
            gray = cv2_module.cvtColor(bgr_frame, cv2_module.COLOR_BGR2GRAY)
            rects = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(24, 24))
            return [
                FaceBox(
                    x=float(rx) / w,
                    y=float(ry) / h,
                    width=float(rw) / w,
                    height=float(rh) / h,
                    confidence=0.9,
                )
                for (rx, ry, rw, rh) in rects
            ]

        return _detect_haar, (lambda: None)


def sample_video_faces(
    source_path: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    sample_fps: float = 2.0,
    analysis_width: int = 480,
    max_samples: int = 300,
    detector_factory: Callable[[Any], tuple[Callable[[Any], list[FaceBox]], Callable[[], None]]] | None = None,
    cv2_module: Any = None,
) -> tuple[int, int, list[FrameFaceSample]]:
    """Stream-sample frames in [clip_start_sec, clip_end_sec] with O(1) memory footprint."""
    duration = clip_end_sec - clip_start_sec
    if duration <= 0:
        raise ValueError("clip_end_sec must be greater than clip_start_sec")

    if cv2_module is None:
        import cv2 as cv2_module  # type: ignore[import-not-found]

    cap = cv2_module.VideoCapture(str(source_path))
    close_fn: Callable[[], None] = lambda: None
    try:
        if not cap.isOpened():
            return 0, 0, []

        src_w = int(cap.get(cv2_module.CAP_PROP_FRAME_WIDTH) or 0)
        src_h = int(cap.get(cv2_module.CAP_PROP_FRAME_HEIGHT) or 0)
        fps = float(cap.get(cv2_module.CAP_PROP_FPS) or 0.0)
        if fps <= 0.0 or fps > 240.0:
            fps = 30.0

        if src_w <= 0 or src_h <= 0 or src_w <= src_h:
            return src_w, src_h, []

        seek_sec = max(0.0, clip_start_sec - source_offset_sec)
        if seek_sec > 0.0:
            cap.set(cv2_module.CAP_PROP_POS_MSEC, seek_sec * 1000.0)

        factory = detector_factory or _create_default_detector
        detect_fn, close_fn = factory(cv2_module)

        clamped_sample_fps = max(0.5, min(5.0, float(sample_fps)))
        step_frames = max(1, int(round(fps / clamped_sample_fps)))
        max_total_frames = max(1, int(round(duration * fps)))

        samples: list[FrameFaceSample] = []
        frame_idx = 0
        while frame_idx < max_total_frames and len(samples) < max_samples:
            if not cap.grab():
                break
            if frame_idx % step_frames == 0:
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    break
                fh, fw = frame.shape[:2]
                if fw > analysis_width > 0:
                    scale = analysis_width / float(fw)
                    resized_h = max(2, int(round(fh * scale)))
                    work_frame = cv2_module.resize(frame, (analysis_width, resized_h))
                else:
                    work_frame = frame
                rel_t = frame_idx / fps
                if rel_t >= duration:
                    break
                faces = tuple(detect_fn(work_frame))
                samples.append(FrameFaceSample(timestamp_sec=rel_t, faces=faces))
                del frame, work_frame
            frame_idx += 1

        return src_w, src_h, samples
    finally:
        try:
            close_fn()
        finally:
            cap.release()


def analyze_clip_framing(
    source_path: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    sample_fps: float = 2.0,
    analysis_width: int = 480,
    max_samples: int = 300,
    detector_factory: Callable[[Any], tuple[Callable[[Any], list[FaceBox]], Callable[[], None]]] | None = None,
    cv2_module: Any = None,
) -> FramingPlan:
    """Analyze a video window and build a memory-safe FramingPlan."""
    src_w, src_h, samples = sample_video_faces(
        source_path,
        clip_start_sec=clip_start_sec,
        clip_end_sec=clip_end_sec,
        source_offset_sec=source_offset_sec,
        sample_fps=sample_fps,
        analysis_width=analysis_width,
        max_samples=max_samples,
        detector_factory=detector_factory,
        cv2_module=cv2_module,
    )
    return build_framing_plan(samples, source_width=src_w, source_height=src_h)


def analyze_clip_framing_best_effort(
    source_path: Path,
    *,
    clip_start_sec: float,
    clip_end_sec: float,
    source_offset_sec: float = 0.0,
    enabled: bool = True,
    sample_fps: float = 2.0,
    analysis_width: int = 480,
    analyzer_fn: Callable[..., FramingPlan] = analyze_clip_framing,
) -> FramingPlan | None:
    """Run face tracking when enabled; degrade safely to None (static center crop) on error."""
    if not enabled:
        return None
    try:
        return analyzer_fn(
            source_path,
            clip_start_sec=clip_start_sec,
            clip_end_sec=clip_end_sec,
            source_offset_sec=source_offset_sec,
            sample_fps=sample_fps,
            analysis_width=analysis_width,
        )
    except Exception as exc:  # noqa: BLE001
        print(
            f"[face_tracker] Warning: failed to analyze clip framing: {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        return None
