# AgriBridge facial verification service

This experimental service uses only the three Buffalo-L ONNX models in
`models/buffalo_l`: `det_10g.onnx`, `2d106det.onnx`, and `w600k_r50.onnx`.
It does not load gender/age or 3D landmark models.

The local development command binds to `127.0.0.1:8005`. The Render Docker
deployment described below binds to the platform port. The service token and
model directory are configured through environment variables. Raw images and
embeddings are held in memory only and are not written to disk.

Administrator login continuously submits bounded frame windows to the
MediaPipe liveness service for live guidance. Buffalo-L identity matching runs
only after the browser observes a blink, and the service still validates
liveness and identity server-side before granting the authenticated session.
After liveness succeeds, Buffalo-L evaluates up to eight quality-ranked,
open-eye frames and retains the existing identity and quality thresholds.
Migration `030_face_verification_observation_budget.sql` must be applied before
enabling this flow; it enforces per-challenge observation limits and the
10-minute pending-session expiry.

```powershell
cd D:\AgriBridge\AgriBridge\python-services\face-auth
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
$env:FACE_AUTH_SERVICE_TOKEN = "<random-32-byte-token>"
$env:FACE_AUTH_MODEL_DIR = "..\..\models\buffalo_l"
uvicorn face_auth.main:app --host 127.0.0.1 --port 8005
```

## Render Docker deployment

### Prepare the model artifact

The three ONNX files are excluded from Git. Do not force-add them or download
substitute weights from an unverified source. From the repository root, verify
and package the existing local files against the tracked manifest:

```powershell
python .\python-services\face-auth\scripts\model_artifact.py verify-local
python .\python-services\face-auth\scripts\model_artifact.py package `
  --output "$env:TEMP\buffalo_l_models.zip"
```

Upload `buffalo_l_models.zip` to an AgriBridge-controlled private object store
using an account authorized to distribute these model files. Configure a
time-limited HTTPS download URL for that exact archive. In the Render service's
**Secret Files**, add a file named `face-auth-model-artifact-url` whose contents
are only that URL. The Dockerfile reads it as a BuildKit secret, downloads the
archive during the image build, and requires exactly the three manifest-listed
ONNX files with the expected byte sizes and SHA-256 hashes. The URL and archive
are not copied into the image. Refresh the secret file if its signed URL expires
before a later uncached build.

The manifest hashes verify file integrity against this repository; they do not
by themselves establish upstream authenticity or model licensing. The artifact
must come from the authorized local files and approved storage described above.

### Render and Vercel settings

Create a Render **Web Service** with **Language/Runtime: Docker**, repository
root as **Root Directory** and build context, and
`python-services/face-auth/Dockerfile` as **Dockerfile Path**. Leave **Docker
Command** empty. Set **Health Check Path** to `/health`. Render supplies `PORT`;
the image starts
`uvicorn face_auth.main:app --app-dir /app/python-services/face-auth --host 0.0.0.0 --port "${PORT:-10000}" --workers 1`.
Render builds the image from the configured Dockerfile; no separate build or
start command is needed.

Set these Render environment variables:

| Variable | Value |
| --- | --- |
| `FACE_AUTH_MODEL_DIR` | `/app/models/buffalo_l` |
| `FACE_AUTH_SERVICE_TOKEN` | A high-entropy secret; also set the same value as Vercel's `FACE_AUTH_SERVICE_TOKEN` |
| `FACE_LIVENESS_SERVICE_URL` | `https://agribridge-face-liveness.onrender.com` |
| `FACE_LIVENESS_SERVICE_TOKEN` | The same secret configured on the deployed MediaPipe service |
| `PORT` | Supplied by Render; do not set manually |

On Vercel, set `FACE_AUTH_SERVICE_URL` to the new Buffalo-L Render service URL,
set `FACE_AUTH_SERVICE_TOKEN` to the matching secret above, and ensure
`FACE_AUTH_ENABLED=true`. Keep the existing Vercel
`FACE_LIVENESS_SERVICE_URL` and `FACE_LIVENESS_SERVICE_TOKEN` values pointed at
the deployed MediaPipe service; the Next.js server and Buffalo-L service both
call it.

### Verify the deployment

After Render reports a successful Docker build and deploy:

1. Request `GET https://<buffalo-l-service>.onrender.com/health`. Expect HTTP
   200 with `models_ready: true` and `liveness_ready: true`.
2. From the Vercel administrator login flow, complete a valid blink challenge
   and face verification using an already enrolled administrator. Confirm a
   successful authorized flow and check Render logs for startup/inference
   errors. Do not send stored templates or service tokens from browser code.
3. Confirm an unauthenticated request to a protected endpoint is rejected.

Render's free instance limit of 512 MB RAM and 0.1 CPU is not a dependable
production target for this service. The three model files total
196,338,575 bytes (about 187 MiB) before ONNX Runtime, NumPy, OpenCV, Python,
and inference buffers are resident. One worker prevents duplicate model
sessions, but model loading/optimization and concurrent requests can exceed
512 MB; 0.1 CPU also makes startup and inference slow. Use the free tier only
for a best-effort smoke test. A paid instance with at least 1 GB RAM (2 GB
provides safer headroom) and more CPU is recommended; verify actual peak memory
and latency with representative requests before production use.
