# syntax=docker/dockerfile:1.7
FROM python:3.13.1-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PRICE_FORECAST_MODEL_DIR=/app/models/price-forecast \
    PRICE_FORECAST_HISTORICAL_PATH=/app/data/market_daily_prices.parquet \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    VECLIB_MAXIMUM_THREADS=1 \
    BLIS_NUM_THREADS=1 \
    OMP_DYNAMIC=FALSE

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgomp1 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --create-home --uid 10001 app

COPY python-services/price-forecast/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY --chown=app:app python-services/price-forecast/main.py ./python-services/price-forecast/main.py
COPY --chown=app:app python-services/price-forecast/data_provider.py ./python-services/price-forecast/data_provider.py
COPY --chown=app:app python-services/price-forecast/feature_engineering.py ./python-services/price-forecast/feature_engineering.py
COPY --chown=app:app python-services/price-forecast/forecasting.py ./python-services/price-forecast/forecasting.py
COPY --chown=app:app python-services/price-forecast/model_registry.py ./python-services/price-forecast/model_registry.py
COPY --chown=app:app python-services/price-forecast/readiness.py ./python-services/price-forecast/readiness.py
COPY --chown=app:app python-services/price-forecast/security.py ./python-services/price-forecast/security.py
COPY --chown=app:app python-services/price-forecast/model_manifest.json ./python-services/price-forecast/model_manifest.json
COPY --chown=app:app python-services/price-forecast/artifact_bundle.py ./python-services/price-forecast/artifact_bundle.py

RUN --mount=type=secret,id=price-forecast-artifact-url,dst=/run/secrets/price-forecast-artifact-url \
    python /app/python-services/price-forecast/artifact_bundle.py install \
      --url-file /run/secrets/price-forecast-artifact-url \
      --model-dir /app/models/price-forecast \
      --historical-path /app/data/market_daily_prices.parquet \
    && chown -R app:app /app/models /app/data

USER app

CMD ["sh", "-c", "exec uvicorn main:app --app-dir /app/python-services/price-forecast --host 0.0.0.0 --port \"${PORT:-10000}\" --workers 1"]
