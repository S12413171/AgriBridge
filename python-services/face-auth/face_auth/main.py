from __future__ import annotations

import hashlib
import hmac
import asyncio
from contextlib import asynccontextmanager
from typing import Literal

import httpx
import numpy as np
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .config import Settings
from .liveness import has_open_closed_open_sequence, select_identity_frame_indices
from .models import FaceRuntime, FaceValidationError, MODEL_VERSION


settings: Settings
runtime: FaceRuntime
inference_semaphore: asyncio.Semaphore


@asynccontextmanager
async def lifespan(app: FastAPI):
    global settings, runtime, inference_semaphore
    settings = Settings.from_environment()
    runtime = FaceRuntime(settings)
    inference_semaphore = asyncio.Semaphore(settings.inference_concurrency)
    yield


app = FastAPI(title="AgriBridge Face Verification", version="1.0.0", lifespan=lifespan)


def authorize(token: str | None = Header(default=None, alias="Authorization")) -> None:
    expected = settings.service_token
    if not token or not token.startswith("Bearer ") or not hmac.compare_digest(
        token.removeprefix("Bearer "),
        expected,
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid service token")


def _read_upload(upload: UploadFile) -> bytes:
    payload = upload.file.read(settings.max_upload_bytes + 1)
    if len(payload) > settings.max_upload_bytes:
        raise FaceValidationError("Image exceeds maximum upload size")
    return payload


def _validate_sequence(
    captures: list,
    sequence: list[Literal["center", "turn_left", "turn_right"]],
) -> np.ndarray:
    if len(captures) != 3 or len(sequence) != 3:
        raise FaceValidationError("A three-frame challenge sequence is required")
    if sequence[0] != "center" or set(sequence) != {"center", "turn_left", "turn_right"}:
        raise FaceValidationError("Invalid challenge sequence")
    for capture, instruction in zip(captures, sequence):
        if instruction == "center" and abs(capture.yaw_proxy) > 0.18:
            raise FaceValidationError("Face movement did not match the challenge")
        if instruction == "turn_left" and capture.yaw_proxy >= -0.055:
            raise FaceValidationError("Face movement did not match the challenge")
        if instruction == "turn_right" and capture.yaw_proxy <= 0.055:
            raise FaceValidationError("Face movement did not match the challenge")
    embeddings = np.stack([capture.embedding for capture in captures])
    mean_embedding = embeddings.mean(axis=0)
    mean_embedding /= np.linalg.norm(mean_embedding)
    similarity = float(np.min(embeddings @ mean_embedding))
    if similarity < 0.70:
        raise FaceValidationError("Captured frames do not consistently show one person")
    hashes = [
        hashlib.sha256(capture.face.box.tobytes() + capture.face.landmarks.tobytes()).digest()
        for capture in captures
    ]
    if len(set(hashes)) != len(hashes):
        raise FaceValidationError("Repeated capture frames are not accepted")
    return mean_embedding.astype(np.float32)


async def _extract_frame(payload: bytes):
    async with inference_semaphore:
        return await run_in_threadpool(runtime.extract, payload)


async def _validate_blink_sequence(payloads: list[bytes]) -> list[int]:
    if not settings.liveness_service_token:
        raise RuntimeError("FACE_SERVICE_UNAVAILABLE")

    files = [
        ("frames", (f"frame-{index}.jpg", payload, "image/jpeg"))
        for index, payload in enumerate(payloads)
    ]
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(
                f"{settings.liveness_service_url}/analyze",
                files=files,
                headers={"Authorization": f"Bearer {settings.liveness_service_token}"},
            )
    except httpx.HTTPError as error:
        raise RuntimeError("FACE_SERVICE_UNAVAILABLE") from error

    if response.status_code == 400:
        try:
            error_body = response.json()
            detail = error_body.get("detail", "INVALID_FRAME_BATCH") if isinstance(error_body, dict) else "INVALID_FRAME_BATCH"
        except ValueError:
            detail = "INVALID_FRAME_BATCH"
        if detail == "NO_FACE":
            raise FaceValidationError("NO_FACE")
        if detail == "MULTIPLE_FACES":
            raise FaceValidationError("MULTIPLE_FACES")
        if detail == "FACE_CHANGED_DURING_CHALLENGE":
            raise FaceValidationError("FACE_CHANGED_DURING_CHALLENGE")
        if detail == "INSUFFICIENT_LIGHTING":
            raise FaceValidationError("INSUFFICIENT_LIGHTING")
        if detail == "INVALID_FRAME_COUNT":
            raise FaceValidationError("INVALID_FRAME_COUNT")
        raise FaceValidationError(str(detail))
    if response.status_code != 200:
        raise RuntimeError("FACE_SERVICE_UNAVAILABLE")

    try:
        result = response.json()
        scores = result["frames"]
    except (ValueError, KeyError, TypeError) as error:
        raise RuntimeError("FACE_SERVICE_UNAVAILABLE") from error
    if (
        not isinstance(scores, list)
        or len(scores) != len(payloads)
        or any(not isinstance(score, dict) for score in scores)
    ):
        raise RuntimeError("FACE_SERVICE_UNAVAILABLE")
    if not has_open_closed_open_sequence(scores):
        raise FaceValidationError("BLINK_NOT_DETECTED")
    indices = select_identity_frame_indices(scores)
    if len(indices) < 3:
        raise FaceValidationError("INSUFFICIENT_RECOGNITION_FRAMES")
    return indices


def _validate_identity_captures(captures: list) -> np.ndarray:
    if len(captures) < 3:
        raise FaceValidationError("A multi-frame face capture is required")
    embeddings = np.stack([capture.embedding for capture in captures])
    mean_embedding = embeddings.mean(axis=0)
    mean_norm = float(np.linalg.norm(mean_embedding))
    if not np.isfinite(mean_embedding).all() or mean_norm <= 0:
        raise FaceValidationError("Recognition output is invalid")
    mean_embedding /= mean_norm
    similarities = embeddings @ mean_embedding
    if float(np.min(similarities)) < 0.70:
        raise FaceValidationError("Captured frames do not consistently show one person")
    hashes = [
        hashlib.sha256(capture.face.box.tobytes() + capture.face.landmarks.tobytes()).digest()
        for capture in captures
    ]
    if len(set(hashes)) != len(hashes):
        raise FaceValidationError("Repeated capture frames are not accepted")
    return mean_embedding.astype(np.float32)


@app.get("/health")
async def health():
    liveness_ready = False
    if settings.liveness_service_token:
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                response = await client.get(
                    f"{settings.liveness_service_url}/health",
                    headers={"Authorization": f"Bearer {settings.liveness_service_token}"},
                )
                liveness_ready = response.status_code == 200
        except httpx.HTTPError:
            liveness_ready = False
    if not liveness_ready:
        raise HTTPException(status_code=503, detail="Face liveness service unavailable")
    return {
        "status": "ready",
        "service": "face-auth",
        "version": app.version,
        "model_version": MODEL_VERSION,
        "models_ready": True,
        "embedding_dimensions": 512,
        "liveness_ready": liveness_ready,
    }


@app.post("/enroll")
async def enroll(
    frames: list[UploadFile] = File(...),
    sequence: str = Form(...),
    _authorized: None = Depends(authorize),
):
    try:
        instructions = sequence.split(",")
        if len(frames) != 3:
            raise FaceValidationError("Exactly three frames are required")
        captures = [await _extract_frame(_read_upload(frame)) for frame in frames]
        embedding = _validate_sequence(captures, instructions)
        return {
            "embedding": embedding.tolist(),
            "model_version": MODEL_VERSION,
            "quality": [capture.quality for capture in captures],
        }
    except FaceValidationError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/verify")
async def verify(
    frames: list[UploadFile] = File(...),
    template: str = Form(...),
    _authorized: None = Depends(authorize),
):
    try:
        if not 8 <= len(frames) <= 16:
            raise FaceValidationError("INVALID_FRAME_COUNT")
        template_embedding = [float(value) for value in template.split(",")]
        payloads = [_read_upload(frame) for frame in frames]
        if sum(map(len, payloads)) > 16 * 1024 * 1024:
            raise FaceValidationError("INVALID_FRAME_BATCH")
        identity_indices = await _validate_blink_sequence(payloads)
        captures = []
        last_quality_error = None
        for index in identity_indices:
            try:
                captures.append(await _extract_frame(payloads[index]))
            except FaceValidationError as error:
                if str(error) not in {"Image is too blurry", "Image lighting is unsuitable"}:
                    raise
                last_quality_error = error
                continue
            if len(captures) == 3:
                break
        if len(captures) < 3:
            if last_quality_error:
                raise last_quality_error
            raise FaceValidationError("INSUFFICIENT_RECOGNITION_FRAMES")
        embedding = _validate_identity_captures(captures)
        similarity = runtime.compare(
            embedding,
            template_embedding,
            settings.embedding_similarity_threshold,
        )
        matched = similarity >= settings.embedding_similarity_threshold
        return {
            "matched": matched,
            "model_version": MODEL_VERSION,
        }
    except (FaceValidationError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.exception_handler(Exception)
async def unexpected_error(_request, error):
    if isinstance(error, HTTPException):
        return JSONResponse(status_code=error.status_code, content={"detail": error.detail})
    if isinstance(error, RuntimeError) and str(error) == "FACE_SERVICE_UNAVAILABLE":
        return JSONResponse(status_code=503, content={"detail": "Face verification service unavailable"})
    return JSONResponse(status_code=500, content={"detail": "Face verification service failed"})
