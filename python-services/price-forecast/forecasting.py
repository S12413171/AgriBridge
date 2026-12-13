"""Coverage-guarded current forecasts and explicitly historical replay."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import math
import os
from typing import Any

import numpy as np
import pandas as pd

from data_provider import (
    SUPPORTED_COMMODITIES,
    normalize_commodity,
    normalize_district,
    normalize_market_key,
    series_frame,
)
from feature_engineering import FEATURE_COLUMNS, build_feature_frame

IST = timezone(timedelta(hours=5, minutes=30))
SUPPORTED_HORIZONS = (1, 3, 7)
MAX_OBSERVATIONS = 500


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value < minimum or value > maximum:
        raise RuntimeError(f"{name} must be between {minimum} and {maximum}")
    return value


def policy() -> dict[str, int]:
    return {
        "max_staleness_days": _env_int("PRICE_FORECAST_MAX_STALENESS_DAYS", 3, 0, 14),
        "persistence_min_reporting_days": _env_int("PRICE_FORECAST_PERSISTENCE_MIN_DAYS", 1, 1, 30),
        "experimental_min_reporting_days": _env_int("PRICE_FORECAST_EXPERIMENTAL_MIN_DAYS", 21, 7, 90),
    }


def validate_identity(district: str, market_key: str, commodity: str, historical: pd.DataFrame) -> tuple[str, str, str]:
    identity = (normalize_district(district), normalize_market_key(market_key), normalize_commodity(commodity))
    if identity[2] not in SUPPORTED_COMMODITIES:
        raise ValueError("unsupported_commodity")
    if historical.empty and os.getenv("PRICE_FORECAST_HISTORICAL_OPTIONAL", "false").strip().lower() in {"1", "true", "yes"}:
        if not identity[0] or not identity[1]:
            raise ValueError("observation_identity_mismatch")
        return identity
    key_rows = historical[historical["district"].eq(identity[0]) & historical["market_key"].map(normalize_market_key).eq(identity[1]) & historical["commodity"].eq(identity[2])]
    if key_rows.empty:
        raise ValueError("unsupported_market_series")
    stored_names = key_rows["market_key"].drop_duplicates().tolist()
    if len(stored_names) != 1:
        raise ValueError("ambiguous_market_identity")
    return identity


def aggregate_live_observations(
    observations: list[dict[str, Any]], identity: tuple[str, str, str], today: date | None = None
) -> tuple[pd.DataFrame, dict[str, Any]]:
    if not observations or len(observations) > MAX_OBSERVATIONS:
        raise ValueError("invalid_observation_count")
    today = today or datetime.now(IST).date()
    normalized = []
    units: set[str] = set()
    expected_identity = tuple(identity)
    for row in observations:
        source_identity = (
            normalize_district(str(row.get("district", ""))),
            normalize_market_key(str(row.get("market_key", ""))),
            normalize_commodity(str(row.get("commodity", ""))),
        )
        if source_identity != expected_identity:
            raise ValueError("observation_identity_mismatch")
        try:
            observed_date = date.fromisoformat(str(row["reporting_date"]))
            minimum = float(row["min_price"])
            maximum = float(row["max_price"])
            modal = float(row["modal_price"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("invalid_observation_schema") from exc
        if observed_date > today or not all(math.isfinite(v) and v > 0 for v in (minimum, maximum, modal)):
            raise ValueError("invalid_observation_values")
        if minimum > modal or modal > maximum:
            raise ValueError("invalid_price_ordering")
        variety = str(row.get("variety") or "").strip().casefold()
        grade = str(row.get("grade") or "").strip().casefold()
        unit = str(row.get("price_unit") or "unverified").strip()
        units.add(unit)
        normalized.append({"arrival_date": pd.Timestamp(observed_date), "modal_price": modal,
                           "min_price": minimum, "max_price": maximum,
                           "variety": variety, "grade": grade, "price_unit": unit})
    if len(units) != 1:
        raise ValueError("mixed_price_units")
    raw = pd.DataFrame(normalized)
    identity_columns = ["arrival_date", "variety", "grade"]
    for _, group in raw.groupby(identity_columns, dropna=False):
        if group[["min_price", "max_price", "modal_price"]].drop_duplicates().shape[0] > 1:
            raise ValueError("conflicting_observations")
    deduplicated = raw.drop_duplicates(identity_columns + ["min_price", "max_price", "modal_price"])
    daily = deduplicated.groupby("arrival_date", as_index=False)["modal_price"].median()
    daily = daily.rename(columns={"arrival_date": "arrival_date"})
    latest = daily["arrival_date"].max().date()
    return daily, {
        "latest_reporting_date": latest.isoformat(),
        "reporting_days": int(daily["arrival_date"].nunique()),
        "observation_rows": int(len(deduplicated)),
        "latest_age_days": (today - latest).days,
        "price_unit": next(iter(units)),
    }


def merge_compatible_sources(historical: pd.DataFrame, live: pd.DataFrame, units_compatible: bool) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """Join only after explicit unit verification; live wins same-day conflicts.

    The current service never sets units_compatible=True because both source
    unit equivalence and live unit metadata remain unverified.
    """
    if not units_compatible:
        raise ValueError("price_unit_incompatible")
    hist = historical.copy()
    current = live.copy()
    hist["arrival_date"] = pd.to_datetime(hist["arrival_date"]).dt.normalize()
    current["arrival_date"] = pd.to_datetime(current["arrival_date"]).dt.normalize()
    hist_keys = hist.set_index("arrival_date")
    live_keys = current.set_index("arrival_date")
    conflicts = []
    for day in hist_keys.index.intersection(live_keys.index):
        before = float(hist_keys.loc[day, "modal_price"])
        after = float(live_keys.loc[day, "modal_price"])
        if before != after:
            conflicts.append({"reporting_date": day.date().isoformat(), "historical_price": before, "live_price": after, "selected_source": "live"})
    result = pd.concat([hist, current]).drop_duplicates("arrival_date", keep="last").sort_values("arrival_date")
    return result.reset_index(drop=True), conflicts


def unavailable(status: str, reason: str, identity: tuple[str, str, str], horizon: int, method: str, coverage: dict[str, Any]) -> dict[str, Any]:
    return {
        "status": status, "unavailable_reason": reason,
        "commodity": identity[2], "district": identity[0], "market_key": identity[1],
        "forecast_origin": coverage.get("latest_reporting_date"),
        "target_date": None if not coverage.get("latest_reporting_date") else (date.fromisoformat(coverage["latest_reporting_date"]) + timedelta(days=horizon)).isoformat(),
        "horizon_days": horizon, "current_observed_price": coverage.get("current_observed_price"),
        "predicted_price": None, "price_unit_status": "unverified",
        "price_unit": coverage.get("price_unit", "unverified"), "method": method,
        "model_name": None, "model_version": "v2", "selection_role": None,
        "is_current_forecast": True, "data_coverage": coverage,
    }


def current_forecast(
    request: dict[str, Any], historical: pd.DataFrame, models: dict[int, dict[str, Any]], today: date | None = None
) -> dict[str, Any]:
    horizon, method = request["horizon_days"], request["method"]
    identity = validate_identity(request["district"], request["market_key"], request["commodity"], historical)
    daily, coverage = aggregate_live_observations(request.get("observations", []), identity, today=today)
    coverage["current_observed_price"] = float(daily.iloc[-1]["modal_price"])
    coverage["historical_live_magnitude_combined"] = False
    coverage["historical_overlap_comparison"] = "not performed because source price units are unverified"
    freshness = policy()
    if coverage["latest_age_days"] > freshness["max_staleness_days"]:
        return unavailable("stale_data", "latest_observation_exceeds_freshness_limit", identity, horizon, method, coverage)
    if method == "experimental_ml":
        if coverage["reporting_days"] < freshness["experimental_min_reporting_days"]:
            return unavailable("insufficient_history", "insufficient_recent_reporting_days", identity, horizon, method, coverage)
        return unavailable("insufficient_history", "price_unit_compatibility_unverified", identity, horizon, method, coverage)
    if method != "persistence":
        raise ValueError("unsupported_method")
    if coverage["reporting_days"] < freshness["persistence_min_reporting_days"]:
        return unavailable("insufficient_history", "insufficient_recent_reporting_days", identity, horizon, method, coverage)
    observed = coverage["current_observed_price"]
    model = models.get(horizon)
    return {
        "status": "available", "unavailable_reason": None,
        "commodity": identity[2], "district": identity[0], "market_key": identity[1],
        "forecast_origin": coverage["latest_reporting_date"],
        "target_date": (date.fromisoformat(coverage["latest_reporting_date"]) + timedelta(days=horizon)).isoformat(),
        "horizon_days": horizon, "current_observed_price": observed, "predicted_price": observed,
        "price_unit_status": "unverified", "price_unit": coverage["price_unit"],
        "method": "persistence", "model_name": "Persistence", "model_version": "v2",
        "selection_role": "validation_selected", "is_current_forecast": True,
        "data_coverage": {**coverage, "persistence_interpretation": "current observation carried forward; this is not a learned trend", "historical_live_magnitude_combined": False},
        "evaluation": model.get("selection_metrics") if model else None,
    }


def historical_replay(request: dict[str, Any], historical: pd.DataFrame, models: dict[int, dict[str, Any]]) -> dict[str, Any]:
    if os.getenv("PRICE_FORECAST_HISTORICAL_OPTIONAL", "false").strip().lower() in {"1", "true", "yes"}:
        raise ValueError("historical_history_disabled")
    horizon, method = request["horizon_days"], request["method"]
    identity = validate_identity(request["district"], request["market_key"], request["commodity"], historical)
    try:
        origin = date.fromisoformat(request["forecast_origin"])
    except (ValueError, TypeError) as exc:
        raise ValueError("invalid_replay_origin") from exc
    if origin > datetime.now(IST).date():
        raise ValueError("replay_origin_cannot_be_future")
    daily = series_frame(historical, *identity, through=origin.isoformat())
    if daily.empty or daily["arrival_date"].max().date() != origin:
        raise ValueError("historical_origin_not_observed")
    if method == "experimental_ml" and origin < date(2024, 1, 1):
        raise ValueError("replay_origin_pre_validation_period")
    feature_rows = build_feature_frame(daily)
    row = feature_rows.loc[feature_rows["forecast_origin"].eq(pd.Timestamp(origin))]
    if len(row) != 1:
        raise ValueError("historical_origin_not_observed")
    observed = float(row.iloc[0]["current_price"])
    if method == "persistence":
        predicted, model_name, role = observed, "Persistence", "validation_selected"
        evaluation = None
    elif method == "experimental_ml":
        artifact = models[horizon]
        features = row[artifact["feature_columns"]]
        prediction = np.asarray(artifact["pipeline"].predict(features), dtype=float).reshape(-1)
        if prediction.size != 1 or not np.isfinite(prediction).all():
            raise ValueError("nonfinite_model_prediction")
        predicted = max(0.0, float(prediction[0]))
        model_name, role = artifact["model_name"], "experimental_ml_candidate"
        evaluation = artifact.get("test_metrics")
    else:
        raise ValueError("unsupported_method")
    latest = origin.isoformat()
    return {
        "status": "available", "unavailable_reason": None,
        "commodity": identity[2], "district": identity[0], "market_key": identity[1],
        "forecast_origin": latest, "target_date": (origin + timedelta(days=horizon)).isoformat(),
        "horizon_days": horizon, "current_observed_price": observed, "predicted_price": predicted,
        "price_unit_status": "unverified", "price_unit": "historical_source_unit_unverified",
        "method": method, "model_name": model_name, "model_version": "v2",
        "selection_role": role, "is_current_forecast": False,
        "data_coverage": {"source": "historical_replay_only", "reporting_days_available": int(daily["arrival_date"].nunique()), "latest_reporting_date": latest, "historical_live_magnitude_combined": False},
        "evaluation": evaluation,
    }
