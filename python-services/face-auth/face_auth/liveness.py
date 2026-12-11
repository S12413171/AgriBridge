from __future__ import annotations

import math
from collections.abc import Mapping, Sequence


OPEN_THRESHOLD = 0.35
CLOSED_THRESHOLD = 0.50
MIN_RECOGNITION_SHARPNESS = 20
MIN_RECOGNITION_BRIGHTNESS = 40
MAX_RECOGNITION_BRIGHTNESS = 220


def has_open_closed_open_sequence(scores: Sequence[Mapping[str, float]]) -> bool:
    if len(scores) < 3:
        return False

    open_before = False
    closed_after_open = False
    for item in scores:
        left = item.get("eyeBlinkLeft")
        right = item.get("eyeBlinkRight")
        if left is None or right is None:
            return False
        if not 0 <= left <= 1 or not 0 <= right <= 1:
            return False

        eyes_open = left <= OPEN_THRESHOLD and right <= OPEN_THRESHOLD
        eyes_closed = left >= CLOSED_THRESHOLD and right >= CLOSED_THRESHOLD
        if eyes_open and closed_after_open:
            return True
        if eyes_closed and open_before:
            closed_after_open = True
        elif eyes_open and not closed_after_open:
            open_before = True
    return False


def select_identity_frame_indices(
    scores: Sequence[Mapping[str, float]],
    maximum: int = 8,
) -> list[int]:
    if maximum <= 0:
        return []

    candidates: list[tuple[int, float]] = []
    for index, item in enumerate(scores):
        left = item.get("eyeBlinkLeft")
        right = item.get("eyeBlinkRight")
        brightness = item.get("brightness")
        sharpness = item.get("sharpness")
        values = (left, right, brightness, sharpness)
        if any(
            type(value) not in (int, float) or not math.isfinite(value)
            for value in values
        ):
            continue
        if (
            left <= OPEN_THRESHOLD
            and right <= OPEN_THRESHOLD
            and MIN_RECOGNITION_BRIGHTNESS <= brightness <= MAX_RECOGNITION_BRIGHTNESS
            and sharpness >= MIN_RECOGNITION_SHARPNESS
        ):
            candidates.append((index, sharpness))

    ranked = sorted(candidates, key=lambda candidate: (-candidate[1], candidate[0]))
    selected: list[int] = []
    for minimum_spacing in (2, 1):
        for index, _sharpness in ranked:
            if index not in selected and all(
                abs(index - chosen) >= minimum_spacing for chosen in selected
            ):
                selected.append(index)
                if len(selected) == maximum:
                    return sorted(selected)
        if len(selected) >= min(3, len(candidates)):
            break
    return sorted(selected)
