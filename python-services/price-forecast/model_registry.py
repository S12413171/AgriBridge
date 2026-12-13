"""Trusted, local-only model loading and manifest verification."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

import joblib

from feature_engineering import FEATURE_COLUMNS

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL_DIR = ROOT / "models" / "price-forecast"
MANIFEST_PATH = Path(__file__).resolve().parent / "model_manifest.json"
MODEL_FILES = {1: "xgboost_1d.joblib", 3: "xgboost_3d.joblib", 7: "xgboost_regularized_7d.joblib"}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def model_dir() -> Path:
    value = Path(os.getenv("PRICE_FORECAST_MODEL_DIR", str(DEFAULT_MODEL_DIR)))
    return value.resolve()


def load_models() -> dict[int, dict[str, Any]]:
    if os.getenv("PRICE_FORECAST_PERSISTENCE_ONLY", "false").strip().lower() in {"1", "true", "yes"}:
        return {}
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    loaded: dict[int, dict[str, Any]] = {}
    for raw_horizon, expected in manifest["models"].items():
        horizon = int(raw_horizon)
        path = model_dir() / expected["artifact"]
        if not path.is_file() or sha256(path) != expected["sha256"]:
            raise RuntimeError(f"Trusted model artifact integrity check failed for horizon {horizon}")
        artifact = joblib.load(path)
        if artifact.get("horizon_days") != horizon or artifact.get("model_name") != expected["model_name"]:
            raise RuntimeError(f"Trusted model metadata does not match manifest for horizon {horizon}")
        if artifact.get("feature_columns") != FEATURE_COLUMNS or artifact.get("feature_columns") != manifest["feature_columns"]:
            raise RuntimeError(f"Trusted model feature schema does not match V2 for horizon {horizon}")
        if artifact.get("training_target_end") != expected["training_target_end"]:
            raise RuntimeError(f"Trusted model training cutoff does not match manifest for horizon {horizon}")
        loaded[horizon] = {
            **artifact,
            "artifact_sha256": expected["sha256"],
            "test_metrics": expected["test_metrics"],
            "selection_metrics": expected["validation_selected"],
            "selection_role": expected["selection_role"],
        }
    return loaded
