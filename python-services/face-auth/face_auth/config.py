from dataclasses import dataclass
from pathlib import Path
import os


@dataclass(frozen=True)
class Settings:
    model_dir: Path
    service_token: str
    max_upload_bytes: int = 4 * 1024 * 1024
    max_image_pixels: int = 8_000_000
    max_image_side: int = 4096
    detection_threshold: float = 0.50
    face_size_min: int = 80
    embedding_similarity_threshold: float = 0.50
    inference_concurrency: int = 2
    intra_op_threads: int = 2
    inter_op_threads: int = 1
    liveness_service_url: str = "http://127.0.0.1:8006"
    liveness_service_token: str = ""

    @classmethod
    def from_environment(cls) -> "Settings":
        model_dir = Path(
            os.getenv("FACE_AUTH_MODEL_DIR", "../../models/buffalo_l")
        ).resolve()
        token = os.getenv("FACE_AUTH_SERVICE_TOKEN", "")
        if not token:
            raise RuntimeError("FACE_AUTH_SERVICE_TOKEN is required")
        return cls(
            model_dir=model_dir,
            service_token=token,
            liveness_service_url=os.getenv(
                "FACE_LIVENESS_SERVICE_URL",
                "http://127.0.0.1:8006",
            ).rstrip("/"),
            liveness_service_token=os.getenv("FACE_LIVENESS_SERVICE_TOKEN", token),
        )
