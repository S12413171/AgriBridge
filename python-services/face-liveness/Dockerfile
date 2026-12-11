FROM python:3.13.1-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libatomic1 \
        libegl1 \
        libgl1 \
        libglib2.0-0 \
        libgles2 \
        libgomp1 \
        libsm6 \
        libstdc++6 \
        libx11-6 \
        libxext6 \
        libxrender1 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --create-home --uid 10001 app

COPY python-services/face-liveness/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY --chown=app:app python-services/face-liveness/face_liveness ./python-services/face-liveness/face_liveness
COPY --chown=app:app models/face_landmarker.task ./models/face_landmarker.task

USER app

CMD ["sh", "-c", "exec uvicorn face_liveness.main:app --app-dir /app/python-services/face-liveness --host 0.0.0.0 --port \"${PORT:-10000}\" --workers 1"]
