from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from face_auth.config import Settings
from face_auth.models import FaceRuntime, FaceValidationError


def capture_embedding(model_dir: Path) -> list[float]:
    runtime = FaceRuntime(Settings(model_dir=model_dir, service_token="local-enrollment"))
    camera = cv2.VideoCapture(0)
    if not camera.isOpened():
        raise RuntimeError("Unable to open the webcam. Check camera permissions and try again.")

    samples: list[np.ndarray] = []
    last_sample_at = 0.0
    last_status = "Center your face in the guide. Press Q to cancel."
    try:
        cv2.namedWindow("AgriBridge private admin enrollment", cv2.WINDOW_NORMAL)
        while len(samples) < 3:
            ok, frame = camera.read()
            if not ok:
                raise RuntimeError("The webcam stopped responding. Try again.")

            preview = frame.copy()
            height, width = preview.shape[:2]
            cv2.ellipse(
                preview,
                (width // 2, height // 2),
                (max(45, width // 5), max(60, height // 3)),
                0,
                0,
                360,
                (64, 200, 96),
                2,
            )
            cv2.putText(
                preview,
                f"Private enrollment: {len(samples)}/3 samples",
                (16, 30),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.65,
                (255, 255, 255),
                2,
                cv2.LINE_AA,
            )
            cv2.putText(
                preview,
                last_status[:80],
                (16, height - 20),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.5,
                (255, 255, 255),
                1,
                cv2.LINE_AA,
            )
            cv2.imshow("AgriBridge private admin enrollment", preview)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                raise RuntimeError("Webcam enrollment was cancelled.")

            now = time.monotonic()
            if now - last_sample_at < 0.6:
                continue
            last_sample_at = now
            encoded, payload = cv2.imencode(".jpg", frame)
            if not encoded:
                last_status = "Unable to process this frame; retrying."
                continue
            try:
                capture = runtime.extract(payload.tobytes())
                candidate = capture.embedding
                if samples and min(float(np.dot(candidate, sample)) for sample in samples) < 0.70:
                    last_status = "Keep the same face centered and hold still."
                    continue
                samples.append(candidate)
                last_status = "Face sample captured; keep looking at the camera."
            except FaceValidationError as error:
                last_status = str(error)

        embedding = np.mean(np.stack(samples), axis=0)
        norm = float(np.linalg.norm(embedding))
        if not np.isfinite(embedding).all() or norm <= 0:
            raise RuntimeError("The recognition pipeline returned an invalid result.")
        return (embedding / norm).astype(np.float32).tolist()
    finally:
        camera.release()
        cv2.destroyAllWindows()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=Path, default=Path("../../models/buffalo_l"))
    args = parser.parse_args()
    try:
        embedding = capture_embedding(args.model_dir.resolve())
    except Exception as error:
        message = str(error).replace("\r", " ").replace("\n", " ").strip()
        print(message or "Private webcam enrollment failed.", file=sys.stderr)
        return 1
    print(json.dumps(embedding, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
