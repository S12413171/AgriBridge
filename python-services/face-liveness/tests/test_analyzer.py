from __future__ import annotations

import unittest
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np

from face_liveness.analyzer import LivenessValidationError, _measure_face_quality, analyze_ordered_frames, create_face_landmarker
from face_liveness.main import MODEL_PATH


class FaceLandmarkerInferenceTests(unittest.TestCase):
    @unittest.skipUnless(MODEL_PATH.is_file(), "MediaPipe task model is not installed")
    def test_actual_model_rejects_frames_without_a_face(self):
        image = np.zeros((480, 640, 3), dtype=np.uint8)
        success, encoded = cv2.imencode(".jpg", image)
        self.assertTrue(success)

        landmarker = create_face_landmarker(MODEL_PATH)
        try:
            for _ in range(2):
                with self.assertRaisesRegex(LivenessValidationError, "NO_FACE"):
                    analyze_ordered_frames([encoded.tobytes()] * 8, landmarker)
        finally:
            landmarker.close()

    def test_invalid_frame_count_is_rejected_before_model_loading(self):
        with self.assertRaisesRegex(LivenessValidationError, "INVALID_FRAME_COUNT"):
            analyze_ordered_frames([b"not-an-image"] * 7, MODEL_PATH)

    def test_lighting_is_measured_inside_the_detected_face_not_the_background(self):
        image = np.zeros((200, 200, 3), dtype=np.uint8)
        rows, columns = np.indices((60, 60))
        face = (90 + ((rows + columns) % 2) * 40).astype(np.uint8)
        image[70:130, 70:130] = face[:, :, None]
        landmarks = [
            SimpleNamespace(x=0.35, y=0.35),
            SimpleNamespace(x=0.65, y=0.35),
            SimpleNamespace(x=0.65, y=0.65),
            SimpleNamespace(x=0.35, y=0.65),
        ]

        brightness, sharpness = _measure_face_quality(image, landmarks)

        self.assertGreaterEqual(brightness, 40)
        self.assertLessEqual(brightness, 220)
        self.assertGreaterEqual(sharpness, 20)

    def test_dark_face_is_rejected_even_when_the_surrounding_frame_is_bright(self):
        image = np.full((200, 200, 3), 255, dtype=np.uint8)
        image[70:130, 70:130] = 20
        landmarks = [
            SimpleNamespace(x=0.35, y=0.35),
            SimpleNamespace(x=0.65, y=0.35),
            SimpleNamespace(x=0.65, y=0.65),
            SimpleNamespace(x=0.35, y=0.65),
        ]

        with self.assertRaisesRegex(LivenessValidationError, "INSUFFICIENT_LIGHTING"):
            _measure_face_quality(image, landmarks)

    def test_blurry_face_is_measured_but_does_not_block_liveness_analysis(self):
        image = np.full((200, 200, 3), 120, dtype=np.uint8)
        landmarks = [
            SimpleNamespace(x=0.35, y=0.35),
            SimpleNamespace(x=0.65, y=0.35),
            SimpleNamespace(x=0.65, y=0.65),
            SimpleNamespace(x=0.35, y=0.65),
        ]

        brightness, sharpness = _measure_face_quality(image, landmarks)

        self.assertGreaterEqual(brightness, 40)
        self.assertLessEqual(brightness, 220)
        self.assertLess(sharpness, 20)


if __name__ == "__main__":
    unittest.main()
