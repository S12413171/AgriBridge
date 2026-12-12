from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import cv2
import numpy as np
import onnxruntime as ort

from .config import Settings


MODEL_VERSION = "buffalo_l-onnx-v1"
STRIDES = (8, 16, 32)
REFERENCE_LANDMARKS = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)


class FaceValidationError(ValueError):
    pass


@dataclass(frozen=True)
class DetectedFace:
    box: np.ndarray
    landmarks: np.ndarray
    confidence: float


@dataclass(frozen=True)
class FaceCapture:
    embedding: np.ndarray
    face: DetectedFace
    quality: dict[str, float | int]
    yaw_proxy: float


def create_session_options(settings: Settings) -> ort.SessionOptions:
    options = ort.SessionOptions()
    options.intra_op_num_threads = settings.intra_op_threads
    options.inter_op_num_threads = settings.inter_op_threads
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    return options


class FaceRuntime:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._validate_model_files()
        options = create_session_options(settings)
        providers = ["CPUExecutionProvider"]
        self.detector = ort.InferenceSession(
            str(settings.model_dir / "det_10g.onnx"),
            sess_options=options,
            providers=providers,
        )
        self.landmarker = ort.InferenceSession(
            str(settings.model_dir / "2d106det.onnx"),
            sess_options=options,
            providers=providers,
        )
        self.recognizer = ort.InferenceSession(
            str(settings.model_dir / "w600k_r50.onnx"),
            sess_options=options,
            providers=providers,
        )
        self._validate_contracts()

    def _validate_model_files(self) -> None:
        required = ("det_10g.onnx", "2d106det.onnx", "w600k_r50.onnx")
        missing = [name for name in required if not (self.settings.model_dir / name).is_file()]
        if missing:
            raise RuntimeError(f"Missing facial model files: {', '.join(missing)}")

    def _validate_contracts(self) -> None:
        detector_input = self.detector.get_inputs()[0]
        detector_outputs = {output.name for output in self.detector.get_outputs()}
        landmark_input = self.landmarker.get_inputs()[0]
        landmark_output = self.landmarker.get_outputs()[0]
        recognizer_input = self.recognizer.get_inputs()[0]
        recognizer_output = self.recognizer.get_outputs()[0]
        if detector_input.shape[1:] != [3, "?", "?"] or not {
            "448",
            "451",
            "454",
            "471",
            "474",
            "477",
            "494",
            "497",
            "500",
        }.issubset(detector_outputs):
            raise RuntimeError("Unexpected SCRFD model contract")
        if landmark_input.shape != ["None", 3, 192, 192] or landmark_output.shape != [1, 212]:
            raise RuntimeError("Unexpected landmark model contract")
        if recognizer_input.shape != ["None", 3, 112, 112] or recognizer_output.shape != [1, 512]:
            raise RuntimeError("Unexpected recognition model contract")

    @staticmethod
    def decode_image(payload: bytes, settings: Settings) -> np.ndarray:
        if not payload:
            raise FaceValidationError("Empty image")
        if len(payload) > settings.max_upload_bytes:
            raise FaceValidationError("Image exceeds maximum upload size")
        image = cv2.imdecode(np.frombuffer(payload, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None or image.size == 0:
            raise FaceValidationError("Malformed image")
        height, width = image.shape[:2]
        if height * width > settings.max_image_pixels:
            raise FaceValidationError("Image exceeds maximum pixel count")
        if max(height, width) > settings.max_image_side:
            raise FaceValidationError("Image exceeds maximum dimensions")
        return image

    @staticmethod
    def _letterbox(image: np.ndarray, target_size: int) -> tuple[np.ndarray, float, int, int]:
        height, width = image.shape[:2]
        scale = min(target_size / width, target_size / height)
        resized_width = max(1, round(width * scale))
        resized_height = max(1, round(height * scale))
        resized = cv2.resize(image, (resized_width, resized_height), interpolation=cv2.INTER_LINEAR)
        canvas = np.zeros((target_size, target_size, 3), dtype=np.uint8)
        canvas[:resized_height, :resized_width] = resized
        offset_x = 0
        offset_y = 0
        return canvas, scale, offset_x, offset_y

    @staticmethod
    def _rgb_normalized_tensor(image: np.ndarray, mean: float, std: float) -> np.ndarray:
        tensor = cv2.cvtColor(image, cv2.COLOR_BGR2RGB).astype(np.float32)
        tensor = (tensor - mean) / std
        return np.transpose(tensor, (2, 0, 1))[None, ...]

    @staticmethod
    def _anchors(feature_size: int, stride: int) -> np.ndarray:
        grid = np.stack(np.mgrid[:feature_size, :feature_size][::-1], axis=-1).astype(np.float32)
        centers = grid.reshape(-1, 2) * stride
        return np.stack([centers] * 2, axis=1).reshape(-1, 2)

    def _detect(self, image: np.ndarray) -> list[DetectedFace]:
        canvas, scale, offset_x, offset_y = self._letterbox(image, 640)
        tensor = self._rgb_normalized_tensor(canvas, 127.5, 128.0)
        outputs = self.detector.run(None, {self.detector.get_inputs()[0].name: tensor})
        output_map = dict(zip((output.name for output in self.detector.get_outputs()), outputs))
        faces: list[DetectedFace] = []
        for stride, score_name, box_name, kps_name in zip(
            STRIDES,
            ("448", "471", "494"),
            ("451", "474", "497"),
            ("454", "477", "500"),
        ):
            scores = output_map[score_name].reshape(-1)
            boxes = output_map[box_name].reshape(-1, 4)
            landmarks = output_map[kps_name].reshape(-1, 5, 2)
            anchors = self._anchors(640 // stride, stride)
            keep = scores >= self.settings.detection_threshold
            keep_indices = np.flatnonzero(keep)
            for index in keep_indices:
                anchor = anchors[index]
                distances = boxes[index]
                points = landmarks[index]
                x1 = (anchor[0] - distances[0] * stride - offset_x) / scale
                y1 = (anchor[1] - distances[1] * stride - offset_y) / scale
                x2 = (anchor[0] + distances[2] * stride - offset_x) / scale
                y2 = (anchor[1] + distances[3] * stride - offset_y) / scale
                points = (points * stride + anchor - np.array([offset_x, offset_y])) / scale
                faces.append(
                    DetectedFace(
                        box=np.array([x1, y1, x2, y2], dtype=np.float32),
                        landmarks=points.astype(np.float32),
                        confidence=float(scores[index]),
                    )
                )
        return self._nms(faces)

    @staticmethod
    def _nms(faces: Sequence[DetectedFace]) -> list[DetectedFace]:
        if not faces:
            return []
        ordered = sorted(faces, key=lambda face: face.confidence, reverse=True)
        retained: list[DetectedFace] = []
        for candidate in ordered:
            discard = False
            for selected in retained:
                x1 = max(candidate.box[0], selected.box[0])
                y1 = max(candidate.box[1], selected.box[1])
                x2 = min(candidate.box[2], selected.box[2])
                y2 = min(candidate.box[3], selected.box[3])
                width = max(0.0, x2 - x1 + 1)
                height = max(0.0, y2 - y1 + 1)
                intersection = width * height
                candidate_area = (candidate.box[2] - candidate.box[0] + 1) * (
                    candidate.box[3] - candidate.box[1] + 1
                )
                selected_area = (selected.box[2] - selected.box[0] + 1) * (
                    selected.box[3] - selected.box[1] + 1
                )
                union = candidate_area + selected_area - intersection
                if union > 0 and intersection / union > 0.4:
                    discard = True
                    break
            if not discard:
                retained.append(candidate)
        return retained

    @staticmethod
    def _select_single_face(faces: Sequence[DetectedFace], settings: Settings) -> DetectedFace:
        if not faces:
            raise FaceValidationError("No usable face detected")
        if len(faces) != 1:
            raise FaceValidationError("Exactly one face is required")
        face = faces[0]
        width = face.box[2] - face.box[0]
        height = face.box[3] - face.box[1]
        if face.confidence < settings.detection_threshold:
            raise FaceValidationError("Face detection confidence is too low")
        if min(width, height) < settings.face_size_min:
            raise FaceValidationError("Detected face is too small")
        return face

    @staticmethod
    def _align_face(image: np.ndarray, landmarks: np.ndarray) -> np.ndarray:
        matrix, _ = cv2.estimateAffinePartial2D(
            landmarks.astype(np.float32),
            REFERENCE_LANDMARKS,
        )
        if matrix is None:
            raise FaceValidationError("Unable to align detected face")
        return cv2.warpAffine(
            image,
            matrix,
            (112, 112),
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0, 0, 0),
        )

    def _landmark_quality(self, image: np.ndarray, face: DetectedFace) -> tuple[np.ndarray, float]:
        x1, y1, x2, y2 = face.box
        width = x2 - x1
        height = y2 - y1
        center = ((x2 + x1) / 2, (y2 + y1) / 2)
        scale = 192 / (max(width, height) * 1.5)
        matrix = np.array(
            [
                [scale, 0.0, -center[0] * scale + 96],
                [0.0, scale, -center[1] * scale + 96],
            ],
            dtype=np.float32,
        )
        crop = cv2.warpAffine(
            image,
            matrix,
            (192, 192),
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0, 0, 0),
        )
        tensor = self._rgb_normalized_tensor(crop, 127.5, 128.0)
        output = self.landmarker.run(
            None,
            {self.landmarker.get_inputs()[0].name: tensor},
        )[0].reshape(106, 2)
        if not np.isfinite(output).all():
            raise FaceValidationError("Landmark output is invalid")
        points = output.reshape(-1, 2)
        points[:, 0:2] += 1
        points[:, 0:2] *= 96
        inverse = cv2.invertAffineTransform(matrix)
        homogeneous = np.concatenate(
            [points, np.ones((points.shape[0], 1), dtype=np.float32)],
            axis=1,
        )
        points = (inverse @ homogeneous.T).T
        eye_distance = float(np.linalg.norm(face.landmarks[0] - face.landmarks[1]))
        if eye_distance <= 0:
            raise FaceValidationError("Invalid face landmarks")
        yaw_proxy = float((face.landmarks[2, 0] - face.landmarks[:2, 0].mean()) / eye_distance)
        return points, yaw_proxy

    @staticmethod
    def _image_quality(
        image: np.ndarray,
        face: DetectedFace,
        facial_landmarks: np.ndarray,
    ) -> dict[str, float | int]:
        x1, y1, x2, y2 = np.clip(
            face.box.astype(int),
            0,
            [image.shape[1], image.shape[0], image.shape[1], image.shape[0]],
        )
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        mask = np.zeros(gray.shape, dtype=np.uint8)
        hull = cv2.convexHull(facial_landmarks.astype(np.int32))
        cv2.fillConvexPoly(mask, hull, 255)
        face_pixels = mask > 0
        if not face_pixels.any():
            raise FaceValidationError("Unable to measure facial image quality")
        sharpness = float(cv2.Laplacian(gray, cv2.CV_32F)[face_pixels].var())
        brightness = float(gray[face_pixels].mean())
        if sharpness < 20:
            raise FaceValidationError("Image is too blurry")
        if brightness < 40 or brightness > 220:
            raise FaceValidationError("Image lighting is unsuitable")
        return {
            "face_width": int(x2 - x1),
            "face_height": int(y2 - y1),
            "sharpness": round(sharpness, 2),
            "brightness": round(brightness, 2),
        }

    def extract(self, payload: bytes) -> FaceCapture:
        image = self.decode_image(payload, self.settings)
        face = self._select_single_face(self._detect(image), self.settings)
        aligned = self._align_face(image, face.landmarks)
        tensor = self._rgb_normalized_tensor(aligned, 127.5, 127.5)
        output = self.recognizer.run(
            None,
            {self.recognizer.get_inputs()[0].name: tensor},
        )[0].reshape(-1)
        embedding = output.astype(np.float32)
        norm = float(np.linalg.norm(embedding))
        if embedding.size != 512 or not np.isfinite(embedding).all() or norm <= 0:
            raise FaceValidationError("Recognition output is invalid")
        embedding /= norm
        facial_landmarks, yaw_proxy = self._landmark_quality(image, face)
        quality = self._image_quality(image, face, facial_landmarks)
        return FaceCapture(
            embedding=embedding,
            face=face,
            quality=quality,
            yaw_proxy=yaw_proxy,
        )

    @staticmethod
    def compare(left: Sequence[float], right: Sequence[float], threshold: float) -> float:
        left_array = np.asarray(left, dtype=np.float32)
        right_array = np.asarray(right, dtype=np.float32)
        if left_array.shape != (512,) or right_array.shape != (512,):
            raise ValueError("Invalid embedding dimensions")
        if not np.isfinite(left_array).all() or not np.isfinite(right_array).all():
            raise ValueError("Embedding contains non-finite values")
        left_norm = float(np.linalg.norm(left_array))
        right_norm = float(np.linalg.norm(right_array))
        if left_norm <= 0 or right_norm <= 0:
            raise ValueError("Embedding norm is invalid")
        similarity = float(np.dot(left_array / left_norm, right_array / right_norm))
        if not np.isfinite(similarity):
            raise ValueError("Similarity is invalid")
        return similarity
