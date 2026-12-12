from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
import pytest
from types import SimpleNamespace
from fastapi.testclient import TestClient

from face_auth.config import Settings
from face_auth.liveness import has_open_closed_open_sequence, select_identity_frame_indices
from face_auth.main import _validate_sequence
from face_auth.models import (
    DetectedFace,
    FaceRuntime,
    FaceValidationError,
    create_session_options,
)


ROOT = Path(__file__).resolve().parents[3]
MODEL_DIR = ROOT / "models" / "buffalo_l"


@pytest.fixture(scope="module")
def runtime() -> FaceRuntime:
    settings = Settings(model_dir=MODEL_DIR, service_token="test-token")
    return FaceRuntime(settings)


def test_models_load_with_expected_contracts(runtime):
    assert runtime.detector.get_inputs()[0].shape[1:] == [3, "?", "?"]
    assert runtime.landmarker.get_outputs()[0].shape == [1, 212]
    assert runtime.recognizer.get_outputs()[0].shape == [1, 512]


def test_onnx_sessions_use_constrained_memory_settings():
    settings = Settings(model_dir=MODEL_DIR, service_token="test-token")
    options = create_session_options(settings)

    assert settings.inference_concurrency == 1
    assert settings.intra_op_threads == 1
    assert settings.inter_op_threads == 1
    assert options.intra_op_num_threads == 1
    assert options.inter_op_num_threads == 1
    assert options.execution_mode == ort.ExecutionMode.ORT_SEQUENTIAL
    assert options.enable_cpu_mem_arena is False
    assert options.enable_mem_pattern is False
    assert options.graph_optimization_level == ort.GraphOptimizationLevel.ORT_DISABLE_ALL


def test_scrfd_anchors_match_insightface_two_anchor_layout(runtime):
    anchors = runtime._anchors(2, 8)
    np.testing.assert_allclose(
        anchors,
        np.array([[0, 0], [0, 0], [8, 0], [8, 0], [0, 8], [0, 8], [8, 8], [8, 8]], dtype=np.float32),
    )


def test_rgb_normalization_matches_insightface_blob_conversion(runtime):
    image = np.array([[[10, 20, 30]]], dtype=np.uint8)
    tensor = runtime._rgb_normalized_tensor(image, 127.5, 128.0)
    np.testing.assert_allclose(
        tensor[0, :, 0, 0],
        (np.array([30, 20, 10], dtype=np.float32) - 127.5) / 128.0,
    )


def test_scrfd_letterbox_matches_insightface_top_left_padding(runtime):
    image = np.zeros((100, 200, 3), dtype=np.uint8)
    image[:, :100] = 255
    canvas, scale, offset_x, offset_y = runtime._letterbox(image, 640)
    assert scale == pytest.approx(3.2)
    assert (offset_x, offset_y) == (0, 0)
    assert canvas.shape == (640, 640, 3)
    assert np.all(canvas[0, 0] == 255)
    assert np.all(canvas[0, -1] == 0)
    assert np.all(canvas[-1, 0] == 0)


def test_nms_matches_insightface_inclusive_threshold(runtime):
    box = np.array([0, 0, 10, 10], dtype=np.float32)
    landmarks = np.zeros((5, 2), dtype=np.float32)
    faces = [
        DetectedFace(box, landmarks, 0.9),
        DetectedFace(box, landmarks, 0.8),
    ]
    assert len(runtime._nms(faces)) == 1


def test_arcface_alignment_uses_reference_landmarks(runtime):
    landmarks = np.array(
        [
            [38.2946, 51.6963],
            [73.5318, 51.5014],
            [56.0252, 71.7366],
            [41.5493, 92.3655],
            [70.7299, 92.2041],
        ],
        dtype=np.float32,
    )
    image = np.arange(112 * 112 * 3, dtype=np.uint8).reshape(112, 112, 3)
    aligned = runtime._align_face(image, landmarks)
    assert aligned.shape == (112, 112, 3)
    np.testing.assert_array_equal(aligned, image)


def test_rejects_no_face(runtime):
    with pytest.raises(FaceValidationError, match="No usable face"):
        runtime._select_single_face([], runtime.settings)
    image = np.zeros((480, 640, 3), dtype=np.uint8)
    _, payload = cv2.imencode(".jpg", image)
    with pytest.raises(FaceValidationError, match="No usable face"):
        runtime.extract(payload.tobytes())


def test_rejects_multiple_faces(runtime):
    box = np.array([20, 20, 120, 120], dtype=np.float32)
    landmarks = np.array([[30, 40], [80, 40], [55, 70], [40, 95], [75, 95]], dtype=np.float32)
    faces = [
        DetectedFace(box, landmarks, 0.9),
        DetectedFace(box + 200, landmarks + 200, 0.9),
    ]
    with pytest.raises(FaceValidationError, match="Exactly one"):
        runtime._select_single_face(faces, runtime.settings)


def test_rejects_malformed_and_oversized_images(runtime):
    with pytest.raises(FaceValidationError, match="Malformed"):
        runtime.decode_image(b"not-an-image", runtime.settings)
    with pytest.raises(FaceValidationError, match="upload size"):
        runtime.decode_image(b"x" * (runtime.settings.max_upload_bytes + 1), runtime.settings)

def test_buffalo_lighting_quality_uses_facial_landmarks_instead_of_background():
    image = np.full((200, 200, 3), 255, dtype=np.uint8)
    rows, columns = np.indices((60, 60))
    face_pixels = (90 + ((rows + columns) % 2) * 40).astype(np.uint8)
    image[70:130, 70:130] = face_pixels[:, :, None]
    face = DetectedFace(
        box=np.array([70, 70, 130, 130], dtype=np.float32),
        landmarks=np.array([[80, 90], [120, 90], [100, 105], [85, 120], [115, 120]], dtype=np.float32),
        confidence=0.9,
    )
    facial_landmarks = np.array([[70, 70], [130, 70], [130, 130], [70, 130]], dtype=np.float32)

    quality = FaceRuntime._image_quality(image, face, facial_landmarks)

    assert quality["brightness"] == pytest.approx(115, abs=3)
    assert quality["sharpness"] >= 20


def test_alignment_output_geometry(runtime):
    image = np.zeros((480, 640, 3), dtype=np.uint8)
    landmarks = np.array(
        [[120, 170], [260, 170], [190, 240], [130, 300], [250, 300]],
        dtype=np.float32,
    )
    aligned = runtime._align_face(image, landmarks)
    assert aligned.shape == (112, 112, 3)
    assert aligned.dtype == np.uint8


def test_embedding_comparison_is_normalized_and_dimension_checked(runtime):
    left = np.ones(512, dtype=np.float32)
    right = np.ones(512, dtype=np.float32)
    assert runtime.compare(left, right, 0.35) == pytest.approx(1.0)
    with pytest.raises(ValueError, match="dimensions"):
        runtime.compare(left[:511], right, 0.35)


def test_challenge_sequence_requires_matching_head_movement():
    embedding = np.ones(512, dtype=np.float32)
    embedding /= np.linalg.norm(embedding)
    captures = [
        SimpleNamespace(
            embedding=embedding,
            yaw_proxy=yaw,
            face=SimpleNamespace(box=np.array([index, 0, 100, 100]), landmarks=np.array([[0, 0]])),
        )
        for index, yaw in enumerate((0.0, -0.1, 0.1))
    ]
    result = _validate_sequence(captures, ["center", "turn_left", "turn_right"])
    assert result.shape == (512,)
    with pytest.raises(FaceValidationError, match="movement"):
        _validate_sequence(
            captures,
            ["center", "turn_right", "turn_left"],
        )


def test_blink_liveness_requires_open_closed_open_for_both_eyes():
    valid = [
        {"eyeBlinkLeft": 0.27, "eyeBlinkRight": 0.26},
        {"eyeBlinkLeft": 0.68, "eyeBlinkRight": 0.58},
        {"eyeBlinkLeft": 0.28, "eyeBlinkRight": 0.25},
    ]
    assert has_open_closed_open_sequence(valid)
    assert not has_open_closed_open_sequence([valid[0], valid[2], valid[0]])
    assert not has_open_closed_open_sequence([
        valid[0],
        {"eyeBlinkLeft": 0.8, "eyeBlinkRight": 0.1},
        valid[2],
    ])
    assert not has_open_closed_open_sequence([valid[0], valid[1]])


def test_identity_selection_uses_open_eyes_and_sufficient_quality_only():
    scores = [
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 100, "sharpness": 30},
        {"eyeBlinkLeft": 0.7, "eyeBlinkRight": 0.7, "brightness": 110, "sharpness": 80},
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 120, "sharpness": 60},
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 120, "sharpness": 18},
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 120, "sharpness": 70},
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 25, "sharpness": 90},
    ]

    assert select_identity_frame_indices(scores, maximum=3) == [0, 2, 4]


def test_identity_selection_returns_fewer_than_three_if_evidence_is_insufficient():
    scores = [
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 100, "sharpness": 30},
        {"eyeBlinkLeft": 0.7, "eyeBlinkRight": 0.7, "brightness": 110, "sharpness": 80},
        {"eyeBlinkLeft": 0.2, "eyeBlinkRight": 0.2, "brightness": 120, "sharpness": 18},
    ]

    assert select_identity_frame_indices(scores) == [0]


def test_health_and_invalid_service_token(monkeypatch):
    monkeypatch.setenv("FACE_AUTH_SERVICE_TOKEN", "test-token")
    monkeypatch.setenv("FACE_AUTH_MODEL_DIR", str(MODEL_DIR))
    from face_auth.main import app

    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 503
        assert health.json()["detail"] == "Face liveness service unavailable"
        rejected = client.post("/enroll")
        assert rejected.status_code == 401
