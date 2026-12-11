FROM python:3.13.1-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    FACE_AUTH_MODEL_DIR=/app/models/buffalo_l

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libglib2.0-0 \
        libgomp1 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --create-home --uid 10001 app

COPY python-services/face-auth/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY --chown=app:app python-services/face-auth/face_auth ./python-services/face-auth/face_auth
COPY --chown=app:app python-services/face-auth/scripts/model_artifact.py ./scripts/model_artifact.py
COPY --chown=app:app models/buffalo_l/model_manifest.json ./models/buffalo_l/model_manifest.json

RUN --mount=type=secret,id=face-auth-model-artifact-url,dst=/run/secrets/face-auth-model-artifact-url,required=true \
    python /app/scripts/model_artifact.py install \
        --url-file /run/secrets/face-auth-model-artifact-url \
        --manifest /app/models/buffalo_l/model_manifest.json \
        --destination /app/models/buffalo_l

RUN chown -R app:app /app/models

USER app

CMD ["sh", "-c", "exec uvicorn face_auth.main:app --app-dir /app/python-services/face-auth --host 0.0.0.0 --port \"${PORT:-10000}\" --workers 1"]
