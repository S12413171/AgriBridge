import hmac
import os
from datetime import date, timedelta
from typing import List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

app = FastAPI(title="Demand Forecasting Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv("AGRIBRIDGE_CORS_ORIGINS", "http://localhost:3000").split(",")
        if origin.strip()
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Service-Token"],
)


class ForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_name: str = Field(min_length=1, max_length=100)
    region: Optional[str] = Field(default="all", max_length=100)
    forecast_days: int = Field(default=30, ge=1, le=365)
    historical_days: int = Field(default=90, ge=1, le=3650)


class ForecastResponse(BaseModel):
    current_demand: float
    predicted_demand: List[float]
    trend: str
    confidence_level: Optional[float]
    recommendations: List[str]
    forecast_dates: List[str]
    model_info: dict


DEMO_DEMAND_DATA = {
    "Tomatoes": {
        "base_demand": 5000,
        "seasonality": [1.0, 1.05, 1.1, 1.15, 1.2, 1.15, 1.1, 1.05, 1.0, 0.95, 0.9, 0.85],
        "trend": 0.02,
    },
    "Onions": {
        "base_demand": 3800,
        "seasonality": [0.9, 0.95, 1.0, 1.05, 1.1, 1.05, 1.0, 0.95, 0.9, 0.85, 0.9, 0.95],
        "trend": 0.01,
    },
    "Potatoes": {
        "base_demand": 5200,
        "seasonality": [0.95, 1.0, 1.05, 1.1, 1.15, 1.1, 1.05, 1.0, 0.95, 0.9, 0.95, 1.0],
        "trend": 0.015,
    },
    "Carrots": {
        "base_demand": 2800,
        "seasonality": [0.85, 0.9, 0.95, 1.0, 1.05, 1.0, 0.95, 0.9, 0.85, 0.8, 0.85, 0.9],
        "trend": 0.025,
    },
    "Cabbage": {
        "base_demand": 3200,
        "seasonality": [0.9, 0.95, 1.0, 1.05, 1.1, 1.05, 1.0, 0.95, 0.9, 0.85, 0.9, 0.95],
        "trend": 0.01,
    },
}


def require_service_token(x_service_token: Optional[str] = Header(default=None)):
    expected_token = os.getenv("DEMAND_FORECASTING_SERVICE_TOKEN", "")
    if len(expected_token) < 32:
        raise HTTPException(status_code=503, detail="Forecast service authentication is not configured.")
    if not x_service_token or not hmac.compare_digest(x_service_token, expected_token):
        raise HTTPException(status_code=401, detail="Invalid service token.")


def require_demo_forecasts_enabled():
    if os.getenv("AGRIBRIDGE_ENVIRONMENT", "production").lower() == "production":
        raise HTTPException(status_code=503, detail="A production forecasting model is not configured.")
    if os.getenv("AGRIBRIDGE_ENABLE_DEMO_FORECASTS") != "true":
        raise HTTPException(status_code=503, detail="Illustrative forecasts are disabled.")


def generate_forecast(product_name: str, forecast_days: int, region: str = "all") -> dict:
    data = DEMO_DEMAND_DATA.get(product_name)
    if data is None:
        raise HTTPException(status_code=400, detail="No forecast data is available for this product.")

    today = date.today()
    predicted_demand = []
    forecast_dates = []
    current_demand = data["base_demand"] * data["seasonality"][today.month - 1]

    for day_offset in range(1, forecast_days + 1):
        forecast_date = today + timedelta(days=day_offset)
        seasonal_factor = data["seasonality"][forecast_date.month - 1]
        trend_factor = 1 + data["trend"] * (day_offset / 30)
        predicted_demand.append(round(data["base_demand"] * seasonal_factor * trend_factor, 2))
        forecast_dates.append(forecast_date.isoformat())

    midpoint = max(1, forecast_days // 2)
    first_half = predicted_demand[:midpoint]
    second_half = predicted_demand[midpoint:] or first_half
    first_average = sum(first_half) / len(first_half)
    second_average = sum(second_half) / len(second_half)
    if second_average > first_average * 1.05:
        trend_direction = "increasing"
    elif second_average < first_average * 0.95:
        trend_direction = "decreasing"
    else:
        trend_direction = "stable"

    recommendations = [
        "Illustrative scenario only; this output is not based on observed market transactions.",
    ]
    if region and region != "all":
        recommendations.append(f"Region filter requested: {region}; regional demand data is not modeled.")

    return {
        "current_demand": round(current_demand, 2),
        "predicted_demand": predicted_demand,
        "trend": trend_direction,
        "confidence_level": None,
        "recommendations": recommendations,
        "forecast_dates": forecast_dates,
    }


@app.get("/")
async def root():
    return {
        "service": "Demand Forecasting API",
        "version": "1.0.0",
        "status": "running",
    }


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


@app.post(
    "/forecast",
    response_model=ForecastResponse,
    dependencies=[Depends(require_service_token), Depends(require_demo_forecasts_enabled)],
)
async def get_forecast(request: ForecastRequest):
    forecast = generate_forecast(
        request.product_name.strip(),
        request.forecast_days,
        request.region or "all",
    )
    return ForecastResponse(
        **forecast,
        model_info={
            "model_type": "illustrative_demo",
            "version": "1.0.0",
            "demo_mode": True,
            "note": "Illustrative seasonal values only; confidence is not estimated.",
        },
    )


@app.get(
    "/products",
    dependencies=[Depends(require_service_token), Depends(require_demo_forecasts_enabled)],
)
async def get_available_products():
    return {"products": list(DEMO_DEMAND_DATA.keys()), "demo_mode": True}


@app.post("/train", dependencies=[Depends(require_service_token)])
async def train_model():
    raise HTTPException(status_code=501, detail="Model training is not implemented.")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8001)
