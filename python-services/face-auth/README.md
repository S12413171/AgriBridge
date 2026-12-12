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

For the current private Supabase `model-artifacts` bucket deployment, create
five signed URLs locally from the repository root:

```powershell
cd D:\AgriBridge\AgriBridge
.\python-services\face-auth\scripts\New-BuffaloLArtifactUrls.ps1
```

The script reads `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the root
`.env.local`, requests signed URLs for `buffalo_l_models.part01` through
`buffalo_l_models.part05` in order, and saves the five lines to
`$env:TEMP\face-auth-model-artifact-urls`. It does not print the URLs. The
secret file is outside the repository and restricted to the current Windows
user. The bucket remains private; no public storage policy is needed. The
default URL lifetime is 24 hours; use
`.\python-services\face-auth\scripts\New-BuffaloLArtifactUrls.ps1 -ExpiresInSeconds 604800`
for a seven-day window if a deployment may take longer.

For local Docker builds, pass the file as a BuildKit secret (do not use a build
argument or environment variable):

```powershell
docker build `
  --secret "id=face-auth-model-artifact-urls,src=$env:TEMP\face-auth-model-artifact-urls" `
  --file .\python-services\face-auth\Dockerfile `
  --tag agribridge-face-auth .
```

For Render, open the service's **Secret Files** and create a file named exactly
`face-auth-model-artifact-urls`. Add the five lines from the local secret file
to that file without printing them in a terminal. Render exposes this file to
the Docker build as a BuildKit secret with the same ID. The Dockerfile reads it
only during the image build, concatenates parts in order, requires exactly
196,338,903 reconstructed bytes, and verifies the ZIP entry list, uncompressed
sizes, and SHA-256 hashes against the tracked manifest. Signed URLs are never
copied into image layers. The secret file name is excluded from the Docker
build context by `.dockerignore`.

The prior single-ZIP flow remains supported: a BuildKit secret named
`face-auth-model-artifact-url` containing one HTTPS URL can still install the
archive using the existing path. Configure only one of the single-archive or
multipart secret files for a build.

Signed URLs expire. Generate and replace the Render secret file immediately
before a build, and regenerate it before any future uncached rebuild after the
configured expiry. Never save signed URLs in Git, build arguments, ordinary
environment variables, or application configuration.

The manifest hashes verify file integrity against this repository; they do not
by themselves establish upstream authenticity or model licensing. The artifact
must come from the authorized local files and approved storage described above.

### Render and Vercel settings

Create a Render **Web Service** with **Language/Runtime: Docker**, leave
**Root Directory** blank to use the repository root as the build context, and
`python-services/face-auth/Dockerfile` as **Dockerfile Path**. Leave **Docker
Command** and **Build Command** empty. Add the multipart file under **Secret
Files** as described above; do not set a URL environment variable. Set
**Health Check Path** to `/health`. Render supplies `PORT`;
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
and inference buffers are resident. The service now uses one Uvicorn worker,
one inference at a time, one intra-op/inter-op thread, disables the CPU memory
arena and memory-pattern allocation, and skips ONNX graph optimizations to
reduce retained allocations and startup work. These settings trade inference
speed for lower memory overhead; they do not guarantee operation within
512 MB. Use the free tier only for a best-effort smoke test. A paid instance
with at least 1 GB RAM (2 GB provides safer headroom) and more CPU is
recommended; verify actual peak memory and latency with representative requests
before production use.
