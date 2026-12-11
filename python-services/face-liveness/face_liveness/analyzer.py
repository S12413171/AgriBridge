from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import cv2
import mediapipe as mp
import numpy as np


MIN_FRAMES = 8
MAX_FRAMES = 16
MAX_FRAME_BYTES = 4 * 1024 * 1024
MAX_TOTAL_BYTES = 16 * 1024 * 1024
class LivenessValidationError(ValueError):
    pass


@dataclass(frozen=True)
class EyeBlinkScores:
    left: float
    right: float
    face_box: tuple[float, float, float, float]
    brightness: float
    sharpness: float


def _decode_frame(payload: bytes) -> np.ndarray:
    if not payload or len(payload) > MAX_FRAME_BYTES:
        raise LivenessValidationError("INVALID_FRAME")
    image = cv2.imdecode(np.frombuffer(payload, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None or image.size == 0:
        raise LivenessValidationError("INVALID_FRAME")
    height, width = image.shape[:2]
    if height * width > 8_000_000 or max(height, width) > 4096:
        raise LivenessValidationError("INVALID_FRAME")
    return cv2.cvtColor(image, cv2.COLOR_BGR2RGB)


def _face_box(landmarks) -> tuple[float, float, float, float]:
    xs = [point.x for point in landmarks]
    ys = [point.y for point in landmarks]
    box = (min(xs), min(ys), max(xs), max(ys))
    if box[2] - box[0] < 0.05 or box[3] - box[1] < 0.05:
        raise LivenessValidationError("NO_FACE")
    return box


def _measure_face_quality(rgb: np.ndarray, landmarks) -> tuple[float, float]:
    height, width = rgb.shape[:2]
    points = np.array(
        [[point.x * width, point.y * height] for point in landmarks],
        dtype=np.int32,
    )
    hull = cv2.convexHull(points)
    mask = np.zeros((height, width), dtype=np.uint8)
    cv2.fillConvexPoly(mask, hull, 255)
    face_pixels = mask > 0
    if not face_pixels.any():
        raise LivenessValidationError("NO_FACE")

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    brightness = float(gray[face_pixels].mean())
    laplacian = cv2.Laplacian(gray, cv2.CV_32F)
    sharpness = float(laplacian[face_pixels].var())
    if brightness < 40 or brightness > 220:
        raise LivenessValidationError("INSUFFICIENT_LIGHTING")
    return brightness, sharpness


def _validate_continuity(boxes: Sequence[tuple[float, float, float, float]]) -> None:
    first = boxes[0]
    first_width = first[2] - first[0]
    first_height = first[3] - first[1]
    first_center = ((first[0] + first[2]) / 2, (first[1] + first[3]) / 2)

    for box in boxes[1:]:
        width = box[2] - box[0]
        height = box[3] - box[1]
        center = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
        displacement = float(np.hypot(center[0] - first_center[0], center[1] - first_center[1]))
        if (
            displacement > 0.18
            or width / first_width < 0.5
            or width / first_width > 2.0
            or height / first_height < 0.5
            or height / first_height > 2.0
        ):
            raise LivenessValidationError("FACE_CHANGED_DURING_CHALLENGE")


def create_face_landmarker(model_path: Path) -> mp.tasks.vision.FaceLandmarker:
    options = mp.tasks.vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(model_path)),
        running_mode=mp.tasks.vision.RunningMode.IMAGE,
        num_faces=2,
        output_face_blendshapes=True,
        min_face_detection_confidence=0.5,
        min_face_presence_confidence=0.5,
        min_tracking_confidence=0.5,
    )
    return mp.tasks.vision.FaceLandmarker.create_from_options(options)


def analyze_ordered_frames(
    payloads: Sequence[bytes],
    landmarker: mp.tasks.vision.FaceLandmarker,
) -> list[EyeBlinkScores]:
    if not MIN_FRAMES <= len(payloads) <= MAX_FRAMES:
        raise LivenessValidationError("INVALID_FRAME_COUNT")
    if sum(map(len, payloads)) > MAX_TOTAL_BYTES:
        raise LivenessValidationError("INVALID_FRAME_BATCH")

    decoded = [_decode_frame(payload) for payload in payloads]
    dimensions = {(image.shape[1], image.shape[0]) for image in decoded}
    if len(dimensions) != 1:
        raise LivenessValidationError("INVALID_FRAME_BATCH")

    boxes: list[tuple[float, float, float, float]] = []
    scores: list[EyeBlinkScores] = []
    for rgb in decoded:
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        result = landmarker.detect(image)
        if not result.face_landmarks:
            raise LivenessValidationError("NO_FACE")
        if len(result.face_landmarks) != 1:
            raise LivenessValidationError("MULTIPLE_FACES")
        if not result.face_blendshapes or len(result.face_blendshapes) != 1:
            raise LivenessValidationError("BLENDSHAPES_UNAVAILABLE")

        categories = {
            category.category_name: float(category.score)
            for category in result.face_blendshapes[0]
        }
        left = categories.get("eyeBlinkLeft")
        right = categories.get("eyeBlinkRight")
        if left is None or right is None or not np.isfinite([left, right]).all():
            raise LivenessValidationError("BLENDSHAPES_UNAVAILABLE")
        box = _face_box(result.face_landmarks[0])
        brightness, sharpness = _measure_face_quality(rgb, result.face_landmarks[0])
        boxes.append(box)
        scores.append(EyeBlinkScores(
            left=left,
            right=right,
            face_box=box,
            brightness=brightness,
            sharpness=sharpness,
        ))

    _validate_continuity(boxes)
    return scores
