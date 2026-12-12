# syntax=docker/dockerfile:1.7
FROM python:3.13.1-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    QUALITY_MODEL_PATH=/app/models/vegqual/best.pt \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    MALLOC_ARENA_MAX=2

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --create-home --uid 10001 app

COPY python-services/veg-quality/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir \
    --extra-index-url https://download.pytorch.org/whl/cpu \
    -r requirements.txt

COPY --chown=app:app python-services/veg-quality/main.py ./python-services/veg-quality/main.py
COPY --chown=app:app models/vegqual/best.pt ./models/vegqual/best.pt

USER app

CMD ["sh", "-c", "exec uvicorn main:app --app-dir /app/python-services/veg-quality --host 0.0.0.0 --port \"${PORT:-10000}\" --workers 1"]
