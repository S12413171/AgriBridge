from __future__ import annotations

import asyncio
import hmac
import io
import os
import threading
import time
import warnings
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

CLASS_NAMES = {
    0: "defected_Potato",
    1: "defected_bitter_gourd",
    2: "defected_brinjal",
    3: "defected_capsicum",
    4: "defected_onion",
    5: "defected_pointed_gourd",
    6: "defected_tomato",
    7: "fresh_bitter_gourd",
    8: "fresh_brinjal",
    9: "fresh_capsicum",
    10: "fresh_onion",
    11: "fresh_pointed_gourd",
    12: "fresh_potato",
    13: "fresh_tomato",
}
VEGETABLE_LABELS = {
    "potato": "Potato",
    "bitter_gourd": "Bitter Gourd",
    "brinjal": "Brinjal",
    "capsicum": "Capsicum",
    "onion": "Onion",
    "pointed_gourd": "Pointed Gourd",
    "tomato": "Tomato",
}
SUPPORTED_FORMATS = {"JPEG", "PNG", "WEBP"}
MAX_UPLOAD_BYTES = int(os.getenv("QUALITY_MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))
MAX_IMAGE_PIXELS = int(os.getenv("QUALITY_MAX_IMAGE_PIXELS", "25000000"))
MAX_IMAGE_SIDE = int(os.getenv("QUALITY_MAX_IMAGE_SIDE", "10000"))
MODEL_VERSION = "vegqual-yolo11n-best"
MODEL_LOCK = threading.Lock()
MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024


class UploadSizeLimitMiddleware:
    def __init__(self, application: Any):
        self.application = application

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http" or scope.get("path") != "/api/quality/predict" or scope.get("method") != "POST":
            await self.application(scope, receive, send)
            return

        limit = MAX_UPLOAD_BYTES + MAX_MULTIPART_OVERHEAD_BYTES
        headers = dict(scope.get("headers", []))
        try:
            if int(headers.get(b"content-length", b"0")) > limit:
                await JSONResponse({"detail": "Image upload exceeds the 10 MB limit"}, status_code=413)(scope, receive, send)
                return
        except ValueError:
            await JSONResponse({"detail": "Invalid request content length"}, status_code=400)(scope, receive, send)
            return

        bytes_received = 0

        async def limited_receive() -> dict[str, Any]:
            nonlocal bytes_received
            message = await receive()
            if message["type"] == "http.request":
                bytes_received += len(message.get("body", b""))
                if bytes_received > limit:
                    raise ValueError("request body too large")
            return message

        try:
            await self.application(scope, limited_receive, send)
        except ValueError as exc:
            if str(exc) != "request body too large":
                raise
            await JSONResponse({"detail": "Image upload exceeds the 10 MB limit"}, status_code=413)(scope, receive, send)


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def model_path() -> Path:
    configured = Path(os.getenv("QUALITY_MODEL_PATH", "models/vegqual/best.pt"))
    return configured.resolve() if configured.is_absolute() else (project_root() / configured).resolve()


def confidence_threshold() -> float:
    try:
        value = float(os.getenv("QUALITY_CONFIDENCE_THRESHOLD", "0.25"))
    except ValueError as exc:
        raise RuntimeError("QUALITY_CONFIDENCE_THRESHOLD must be a number from 0 to 1") from exc
    if not 0 <= value <= 1:
        raise RuntimeError("QUALITY_CONFIDENCE_THRESHOLD must be from 0 to 1")
    return value


def image_size() -> int:
    try:
        value = int(os.getenv("QUALITY_IMAGE_SIZE", "640"))
    except ValueError as exc:
        raise RuntimeError("QUALITY_IMAGE_SIZE must be a positive integer") from exc
    if value < 32 or value > 4096:
        raise RuntimeError("QUALITY_IMAGE_SIZE must be from 32 to 4096")
    return value


def validate_service_settings() -> None:
    confidence_threshold()
    image_size()
    if MAX_UPLOAD_BYTES <= 0 or MAX_IMAGE_PIXELS <= 0 or MAX_IMAGE_SIDE <= 0:
        raise RuntimeError("Upload byte and image dimension limits must be positive")


def normalized_names(names: Any) -> dict[int, str]:
    if isinstance(names, dict):
        return {int(key): str(value) for key, value in names.items()}
    if isinstance(names, (list, tuple)):
        return {index: str(value) for index, value in enumerate(names)}
    raise RuntimeError("Model class mapping is missing or invalid")


def load_model() -> Any:
    path = model_path()
    if not path.is_file():
        raise RuntimeError(f"Vegetable quality model was not found: {path}")
    try:
        from ultralytics import YOLO
    except ImportError as exc:
        raise RuntimeError("Ultralytics is required to load the vegetable quality model") from exc

    model = YOLO(str(path), task="detect")
    actual_names = normalized_names(model.names)
    if actual_names != CLASS_NAMES:
        raise RuntimeError("Model class mapping does not match the expected 14 vegetable quality classes")
    model.to("cpu")
    return model


def decode_image(contents: bytes) -> tuple[Image.Image, int, int]:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(contents)) as source:
                if source.format not in SUPPORTED_FORMATS:
                    raise HTTPException(status_code=415, detail="Supported image formats are JPEG, PNG, and WebP")
                width, height = source.size
                if width <= 0 or height <= 0 or width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE:
                    raise HTTPException(status_code=413, detail="Image dimensions exceed the supported limit")
                if width * height > MAX_IMAGE_PIXELS:
                    raise HTTPException(status_code=413, detail="Image pixel count exceeds the supported limit")
                source.verify()
            with Image.open(io.BytesIO(contents)) as image:
                image.load()
                oriented = ImageOps.exif_transpose(image)
                return oriented.convert("RGB"), oriented.width, oriented.height
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise HTTPException(status_code=400, detail="The uploaded image is empty, corrupt, or cannot be decoded") from exc


def vegetable_key(class_name: str) -> str:
    return class_name.split("_", maxsplit=1)[1].lower()


def run_prediction(model: Any, image: Image.Image, confidence: float, size: int) -> list[dict[str, Any]]:
    with MODEL_LOCK:
        results = model.predict(
            source=image,
            conf=confidence,
            imgsz=size,
            device="cpu",
            agnostic_nms=True,
            iou=0.5,
            verbose=False,
        )
    boxes = results[0].boxes if results else None
    if boxes is None:
        return []

    predictions: list[dict[str, Any]] = []
    coordinates = boxes.xyxy.cpu().tolist()
    class_ids = boxes.cls.cpu().tolist()
    confidences = boxes.conf.cpu().tolist()
    if not (len(coordinates) == len(class_ids) == len(confidences)):
        raise RuntimeError("Model returned inconsistent detection tensors")
    for coordinates_for_box, raw_class_id, score in zip(coordinates, class_ids, confidences):
        class_id = int(raw_class_id)
        class_name = CLASS_NAMES.get(class_id)
        if class_name is None:
            raise RuntimeError(f"Model returned an unrecognized class ID: {class_id}")
        key = vegetable_key(class_name)
        x1, y1, x2, y2 = (float(value) for value in coordinates_for_box)
        predictions.append(
            {
                "class_id": class_id,
                "class_name": class_name,
                "vegetable": VEGETABLE_LABELS[key],
                "condition": "fresh" if class_name.startswith("fresh_") else "defective",
                "confidence": float(score),
                "bounding_box": {"x1": x1, "y1": y1, "x2": x2, "y2": y2},
            }
        )
    return predictions


def summarize_predictions(predictions: list[dict[str, Any]]) -> dict[str, Any]:
    per_vegetable: dict[str, dict[str, int]] = {}
    for prediction in predictions:
        key = prediction["vegetable"]
        counts = per_vegetable.setdefault(key, {"fresh": 0, "defective": 0, "total": 0})
        counts[prediction["condition"]] += 1
        counts["total"] += 1

    fresh_count = sum(item["condition"] == "fresh" for item in predictions)
    total = len(predictions)
    warnings_list = [
        "Predictions use visible image characteristics and may be incorrect.",
        "Freshness percentage is based only on detected object counts; it is not weight, food-safety, or whole-consignment measurement.",
        "The model supports potato, bitter gourd, brinjal, capsicum, onion, pointed gourd, and tomato; it may not recognize other vegetables.",
        "This assessment is advisory and is not a food safety certification.",
    ]
    if total == 0:
        warnings_list.append("No supported vegetable objects were detected. Try a clearer image with supported vegetables visible.")

    return {
        "model_version": MODEL_VERSION,
        "detected_vegetables": list(per_vegetable),
        "detections": predictions,
        "total_detected_objects": total,
        "fresh_count": fresh_count,
        "defective_count": total - fresh_count,
        "per_vegetable_counts": per_vegetable,
        "visible_freshness_percentage": round(fresh_count / total * 100, 2) if total else None,
        "warnings": warnings_list,
    }


async def require_service_token(x_service_token: str | None = Header(default=None, alias="X-Service-Token")) -> None:
    expected = os.getenv("QUALITY_SERVICE_TOKEN", "")
    if len(expected) < 32:
        raise HTTPException(status_code=503, detail="Quality inference service authentication is not configured")
    if not x_service_token or not hmac.compare_digest(x_service_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


@asynccontextmanager
async def lifespan(application: FastAPI):
    validate_service_settings()
    application.state.model = await asyncio.to_thread(load_model)
    yield
    application.state.model = None


app = FastAPI(title="AgriBridge Vegetable Quality Service", version="1.0.0", lifespan=lifespan)
app.add_middleware(UploadSizeLimitMiddleware)


@app.get("/health")
async def health(request: Request, response: Response) -> dict[str, Any]:
    loaded = getattr(request.app.state, "model", None) is not None
    response.status_code = 200 if loaded else 503
    return {"status": "healthy" if loaded else "not_ready", "model_loaded": loaded, "model_version": MODEL_VERSION}


@app.get("/api/quality/classes", dependencies=[Depends(require_service_token)])
async def classes() -> dict[str, Any]:
    return {
        "classes": [
            {
                "class_id": class_id,
                "class_name": class_name,
                "vegetable": VEGETABLE_LABELS[vegetable_key(class_name)],
                "condition": "fresh" if class_name.startswith("fresh_") else "defective",
            }
            for class_id, class_name in CLASS_NAMES.items()
        ]
    }


@app.post("/api/quality/predict", dependencies=[Depends(require_service_token)])
async def predict(
    request: Request,
    file: UploadFile = File(...),
    confidence: float | None = Form(default=None, ge=0, le=1),
) -> dict[str, Any]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="An image file is required")
    contents = await file.read(MAX_UPLOAD_BYTES + 1)
    await file.close()
    if not contents:
        raise HTTPException(status_code=400, detail="The uploaded image is empty")
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image upload exceeds the 10 MB limit")

    model = getattr(request.app.state, "model", None)
    if model is None:
        raise HTTPException(status_code=503, detail="Vegetable quality model is not available")

    started = time.perf_counter()
    image, width, height = await run_in_threadpool(decode_image, contents)
    predictions = await run_in_threadpool(
        run_prediction,
        model,
        image,
        confidence if confidence is not None else confidence_threshold(),
        image_size(),
    )
    response = summarize_predictions(predictions)
    response["image"] = {"width": width, "height": height}
    response["processing_time_ms"] = round((time.perf_counter() - started) * 1000, 2)
    return response
