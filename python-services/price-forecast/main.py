"""Authenticated FastAPI inference service; it has no Supabase credentials."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import date
import os
from typing import Literal

import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from starlette.concurrency import run_in_threadpool

from data_provider import SUPPORTED_COMMODITIES, load_historical
from forecasting import MAX_OBSERVATIONS, SUPPORTED_HORIZONS, current_forecast, historical_replay, policy, series_frame, validate_identity
from model_registry import load_models
from readiness import current_readiness_report
from security import token_is_authorized


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    district: str = Field(min_length=1, max_length=100)
    market_key: str = Field(min_length=1, max_length=120)
    commodity: str = Field(min_length=1, max_length=80)
    reporting_date: date
    min_price: float = Field(gt=0, allow_inf_nan=False)
    max_price: float = Field(gt=0, allow_inf_nan=False)
    modal_price: float = Field(gt=0, allow_inf_nan=False)
    price_unit: str | None = Field(default=None, max_length=80)
    variety: str | None = Field(default=None, max_length=120)
    grade: str | None = Field(default=None, max_length=120)
    original_commodity: str | None = Field(default=None, max_length=120)
    last_synchronized_at: str | None = Field(default=None, max_length=80)


class ForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["current", "historical_replay"] = "current"
    district: str = Field(min_length=1, max_length=100)
    market_key: str = Field(min_length=1, max_length=120)
    commodity: str = Field(min_length=1, max_length=80)
    horizon_days: StrictInt
    method: Literal["persistence", "experimental_ml"] = "persistence"
    forecast_origin: date | None = None
    observations: list[Observation] | None = Field(default=None, max_length=MAX_OBSERVATIONS)


class ReadinessRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    observations: list[Observation] = Field(default_factory=list, max_length=10_000)


@asynccontextmanager
async def lifespan(app: FastAPI):
    persistence_only = os.getenv("PRICE_FORECAST_PERSISTENCE_ONLY", "false").strip().lower() in {"1", "true", "yes"}
    app.state.models = {} if persistence_only else load_models()
    try:
        app.state.historical = load_historical()
    except (FileNotFoundError, OSError, RuntimeError):
        optional_history = os.getenv("PRICE_FORECAST_HISTORICAL_OPTIONAL", "false").strip().lower() in {"1", "true", "yes"}
        if not optional_history:
            raise
        app.state.historical = pd.DataFrame(columns=["district", "market_key", "commodity", "arrival_date", "modal_price"])
    historical = app.state.historical
    series_cache: dict[str, list[dict[str, object]]] = {}
    replay_cache: dict[tuple[str, str, str], dict[str, object]] = {}
    for commodity in SUPPORTED_COMMODITIES:
        selected = historical[historical["commodity"].eq(commodity)]
        series: list[dict[str, object]] = []
        for (district, market_key), group in selected.groupby(["district", "market_key"], sort=True):
            dates = sorted(group["arrival_date"].dt.date.unique().tolist())
            if dates:
                series.append({
                    "district": str(district),
                    "market_key": str(market_key),
                    "first_date": dates[0].isoformat(),
                    "last_date": dates[-1].isoformat(),
                    "observation_count": int(len(dates)),
                })
        series_cache[commodity] = series
    app.state.historical_series_cache = series_cache
    app.state.replay_options_cache = replay_cache
    yield


app = FastAPI(title="AgriBridge Price Forecast", version="2.0.0", lifespan=lifespan)


class ForecastBodyLimitMiddleware:
    """Enforce a byte limit even if the caller omits Content-Length."""

    def __init__(self, application, maximum: int = 1_000_000):
        self.application = application
        self.maximum = maximum

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") != "POST":
            await self.application(scope, receive, send)
            return
        route_limits = {"/forecast": self.maximum, "/readiness": 2_000_000}
        maximum = route_limits.get(scope.get("path"))
        if maximum is None:
            await self.application(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        try:
            if int(headers.get(b"content-length", b"0")) > maximum:
                from starlette.responses import JSONResponse
                await JSONResponse({"detail": "request_body_too_large"}, status_code=413)(scope, receive, send)
                return
        except ValueError:
            from starlette.responses import JSONResponse
            await JSONResponse({"detail": "invalid_content_length"}, status_code=400)(scope, receive, send)
            return

        contents = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            if message["type"] == "http.request":
                contents.extend(message.get("body", b""))
                if len(contents) > maximum:
                    from starlette.responses import JSONResponse
                    await JSONResponse({"detail": "request_body_too_large"}, status_code=413)(scope, receive, send)
                    return
                if not message.get("more_body", False):
                    break
        delivered = False

        async def replay_receive():
            nonlocal delivered
            if delivered:
                return {"type": "http.request", "body": b"", "more_body": False}
            delivered = True
            return {"type": "http.request", "body": bytes(contents), "more_body": False}

        await self.application(scope, replay_receive, send)


app.add_middleware(ForecastBodyLimitMiddleware)


async def require_service_token(authorization: str | None = Header(default=None)) -> None:
    prefix = "Bearer "
    candidate = authorization[len(prefix):] if authorization and authorization.startswith(prefix) else None
    if not token_is_authorized(candidate):
        raise HTTPException(status_code=401, detail="Service authentication required")


@app.get("/health")
async def health(request: Request, response: Response):
    models = getattr(request.app.state, "models", None)
    historical = getattr(request.app.state, "historical", None)
    persistence_only = os.getenv("PRICE_FORECAST_PERSISTENCE_ONLY", "false").strip().lower() in {"1", "true", "yes"}
    optional_history = os.getenv("PRICE_FORECAST_HISTORICAL_OPTIONAL", "false").strip().lower() in {"1", "true", "yes"}
    models_ready = isinstance(models, dict) and (
        persistence_only or set(models) == set(SUPPORTED_HORIZONS)
    )
    historical_ready = (
        isinstance(historical, pd.DataFrame)
        and not historical.empty
        and {"district", "market_key", "commodity", "arrival_date", "modal_price"}.issubset(historical.columns)
    ) or (optional_history and isinstance(historical, pd.DataFrame))
    ready = models_ready and historical_ready and bool(os.getenv("PRICE_FORECAST_SERVICE_TOKEN"))
    response.status_code = 200 if ready else 503
    return {
        "status": "ready" if ready else "not_ready",
        "model_readiness": models_ready,
        "historical_readiness": historical_ready,
        "model_version": "v2",
    }


@app.get("/capabilities", dependencies=[Depends(require_service_token)])
async def capabilities():
    return {
        "supported_commodities": list(SUPPORTED_COMMODITIES),
        "supported_horizons_days": list(SUPPORTED_HORIZONS),
        "methods": {
            "persistence": {"selection_role": "validation_selected", "current_requirements": "fresh positive observation; carries current price forward and is not a learned trend"},
            "experimental_ml": {"selection_role": "experimental_ml_candidate", "historical_replay": True, "current_inference": "blocked until recent history and source-unit compatibility are verified"},
        },
        "coverage_policy": policy(),
        "policy_thresholds_are_provisional": True,
        "price_units": "unverified; no conversion is performed",
    }


@app.post("/readiness", dependencies=[Depends(require_service_token)])
async def readiness(body: ReadinessRequest, request: Request):
    observations = [row.model_dump(mode="json") for row in body.observations]
    try:
        async with asyncio.timeout(30):
            return await run_in_threadpool(
                current_readiness_report,
                observations,
                request.app.state.historical,
                request.app.state.models,
            )
    except TimeoutError as exc:
        raise HTTPException(status_code=503, detail="readiness_execution_timeout") from exc
    except ValueError as exc:
        safe_code = str(exc)
        if safe_code == "invalid_readiness_identity":
            raise HTTPException(status_code=422, detail=safe_code) from exc
        raise HTTPException(status_code=422, detail="invalid_readiness_request") from exc


@app.get("/replay-options", dependencies=[Depends(require_service_token)])
async def replay_options(
    request: Request,
    commodity: str = Query(min_length=1, max_length=80),
    district: str = Query(min_length=1, max_length=100),
    market_key: str = Query(min_length=1, max_length=120),
):
    if commodity not in SUPPORTED_COMMODITIES:
        raise HTTPException(status_code=422, detail="unsupported_commodity")
    cache = getattr(request.app.state, "replay_options_cache", {})
    cache_key = (commodity, district, market_key)
    if cache_key in cache:
        return cache[cache_key]
    try:
        identity = validate_identity(district, market_key, commodity, request.app.state.historical)
        daily = series_frame(request.app.state.historical, *identity)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    dates = [value.date().isoformat() for value in daily["arrival_date"] if value.date() >= date(2024, 1, 1)]
    payload = {"commodity": commodity, "district": identity[0], "market_key": identity[1], "source": "historical_replay_only", "dates": dates[-180:]}
    cache[cache_key] = payload
    return payload


@app.get("/historical-series", dependencies=[Depends(require_service_token)])
async def historical_series(
    request: Request,
    commodity: str = Query(min_length=1, max_length=80),
):
    if commodity not in SUPPORTED_COMMODITIES:
        raise HTTPException(status_code=422, detail="unsupported_commodity")
    series = getattr(request.app.state, "historical_series_cache", {}).get(commodity, [])
    return {
        "commodity": commodity,
        "source": "research_history",
        "licensing": "research_data_not_publicly_authorized",
        "series": series,
    }


@app.get("/historical-observations", dependencies=[Depends(require_service_token)])
async def historical_observations(
    request: Request,
    commodity: str = Query(min_length=1, max_length=80),
    district: str = Query(min_length=1, max_length=100),
    market_key: str = Query(min_length=1, max_length=120),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    limit: int = Query(default=365, ge=1, le=365),
):
    if commodity not in SUPPORTED_COMMODITIES:
        raise HTTPException(status_code=422, detail="unsupported_commodity")
    if from_date and to_date and from_date > to_date:
        raise HTTPException(status_code=422, detail="invalid_date_range")
    try:
        identity = validate_identity(district, market_key, commodity, request.app.state.historical)
        daily = series_frame(request.app.state.historical, *identity)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if from_date:
        daily = daily[daily["arrival_date"].dt.date >= from_date]
    if to_date:
        daily = daily[daily["arrival_date"].dt.date <= to_date]
    daily = daily.sort_values("arrival_date").tail(limit)
    observations = [
        {
            "commodity": commodity,
            "district": identity[0],
            "market_key": identity[1],
            "reporting_date": row["arrival_date"].date().isoformat(),
            "modal_price": float(row["modal_price"]),
            "min_price": None,
            "max_price": None,
            "price_unit": "historical_source_unit_unverified",
            "variety": None,
            "grade": None,
        }
        for _, row in daily.iterrows()
    ]
    return {
        "commodity": commodity,
        "district": identity[0],
        "market_key": identity[1],
        "source": "research_history",
        "licensing": "research_data_not_publicly_authorized",
        "count": len(observations),
        "observations": observations,
    }


@app.post("/forecast", dependencies=[Depends(require_service_token)])
async def forecast(body: ForecastRequest, request: Request):
    if body.horizon_days not in SUPPORTED_HORIZONS:
        raise HTTPException(status_code=422, detail="unsupported_horizon")
    if body.mode == "current":
        if body.forecast_origin is not None:
            raise HTTPException(status_code=422, detail="current_origin_comes_from_latest_reporting_date")
        if not body.observations:
            raise HTTPException(status_code=422, detail="current_observations_required")
    else:
        if body.forecast_origin is None or body.observations:
            raise HTTPException(status_code=422, detail="historical_replay_requires_origin_and_no_live_observations")
    payload = body.model_dump(mode="json")
    try:
        async with asyncio.timeout(30):
            if body.mode == "current":
                result = await run_in_threadpool(current_forecast, payload, request.app.state.historical, request.app.state.models)
            else:
                result = await run_in_threadpool(historical_replay, payload, request.app.state.historical, request.app.state.models)
    except TimeoutError as exc:
        raise HTTPException(status_code=503, detail="forecast_execution_timeout") from exc
    except ValueError as exc:
        safe_code = str(exc)
        if safe_code in {"unsupported_commodity", "unsupported_market_series", "ambiguous_market_identity", "invalid_observation_count", "observation_identity_mismatch", "invalid_observation_schema", "invalid_observation_values", "invalid_price_ordering", "mixed_price_units", "conflicting_observations", "invalid_replay_origin", "replay_origin_cannot_be_future", "historical_origin_not_observed", "replay_origin_pre_validation_period", "historical_history_disabled", "unsupported_method"}:
            raise HTTPException(status_code=422, detail=safe_code) from exc
        raise HTTPException(status_code=422, detail="invalid_forecast_request") from exc
    return result
