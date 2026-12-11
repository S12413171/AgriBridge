from __future__ import annotations
import asyncio
import hmac
import os
from contextlib import asynccontextmanager
from pathlib import Path

import mediapipe as mp
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .analyzer import (
    MAX_FRAME_BYTES,
    MAX_FRAMES,
    MAX_TOTAL_BYTES,
    MIN_FRAMES,
    LivenessValidationError,
    analyze_ordered_frames,
    create_face_landmarker,
)


DEFAULT_MODEL_PATH = Path(__file__).resolve().parents[3] / "models" / "face_landmarker.task"
MODEL_PATH = Path(os.getenv("FACE_LIVENESS_MODEL_PATH", str(DEFAULT_MODEL_PATH))).resolve()
SERVICE_TOKEN = os.getenv("FACE_LIVENESS_SERVICE_TOKEN") or os.getenv("FACE_AUTH_SERVICE_TOKEN", "")
inference_semaphore: asyncio.Semaphore
landmarker: mp.tasks.vision.FaceLandmarker | None = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global inference_semaphore, landmarker
    if not SERVICE_TOKEN:
        raise RuntimeError("FACE_LIVENESS_SERVICE_TOKEN or FACE_AUTH_SERVICE_TOKEN is required")
    if not MODEL_PATH.is_file():
        raise RuntimeError(f"MediaPipe model asset is missing: {MODEL_PATH}")
    inference_semaphore = asyncio.Semaphore(1)
    landmarker = await run_in_threadpool(create_face_landmarker, MODEL_PATH)
    try:
        yield
    finally:
        if landmarker is not None:
            landmarker.close()
            landmarker = None


app = FastAPI(title="AgriBridge Face Liveness", version="1.0.0", lifespan=lifespan)


def authorize(token: str | None = Header(default=None, alias="Authorization")) -> None:
    if not token or not token.startswith("Bearer ") or not hmac.compare_digest(
        token.removeprefix("Bearer "),
        SERVICE_TOKEN,
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid service token")


@app.get("/health")
async def health():
    return {
        "status": "ready",
        "service": "face-liveness",
        "model": "mediapipe-face-landmarker",
        "blendshapes_ready": True,
    }


@app.post("/analyze")
async def analyze(
    frames: list[UploadFile] = File(...),
    _authorized: None = Depends(authorize),
):
    if not MIN_FRAMES <= len(frames) <= MAX_FRAMES:
        raise HTTPException(status_code=400, detail="INVALID_FRAME_COUNT")

    payloads: list[bytes] = []
    total_bytes = 0
    for upload in frames:
        payload = await upload.read(MAX_FRAME_BYTES + 1)
        if len(payload) > MAX_FRAME_BYTES:
            raise HTTPException(status_code=400, detail="INVALID_FRAME")
        total_bytes += len(payload)
        if total_bytes > MAX_TOTAL_BYTES:
            raise HTTPException(status_code=413, detail="INVALID_FRAME_BATCH")
        payloads.append(payload)

    try:
        if landmarker is None:
            raise RuntimeError("MediaPipe face landmarker is not initialized")
        async with inference_semaphore:
            scores = await run_in_threadpool(analyze_ordered_frames, payloads, landmarker)
    except LivenessValidationError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=503, detail="LIVENESS_INFERENCE_UNAVAILABLE") from error

    return {
        "frames": [
            {
                "eyeBlinkLeft": item.left,
                "eyeBlinkRight": item.right,
                "faceBox": item.face_box,
                "brightness": item.brightness,
                "sharpness": item.sharpness,
            }
            for item in scores
        ],
    }


@app.exception_handler(Exception)
async def unexpected_error(_request, error):
    if isinstance(error, HTTPException):
        return JSONResponse(status_code=error.status_code, content={"detail": error.detail})
    return JSONResponse(status_code=500, content={"detail": "Face liveness service failed"})
