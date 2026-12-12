# Vegetable quality inference service

The service loads the supplied `models/vegqual/best.pt` once at startup, verifies all 14 class IDs/names, and runs inference on CPU. It does not download weights or train the model. Bind it to loopback (or a private network) and set the same high-entropy service token in the Python process and the Next.js server environment.

## Windows PowerShell setup

Run from the AgriBridge project root (`D:\AgriBridge\AgriBridge`). Python 3.11–3.13 is supported.

```powershell
python -m venv python-services\veg-quality\.venv
& .\python-services\veg-quality\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision
python -m pip install -r python-services\veg-quality\requirements.txt

$env:QUALITY_MODEL_PATH = (Resolve-Path .\models\vegqual\best.pt).Path
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$env:QUALITY_SERVICE_TOKEN = [Convert]::ToBase64String($bytes)
```

Copy that generated token into the server-only `QUALITY_SERVICE_TOKEN` setting used by Next.js. Keep it out of `NEXT_PUBLIC_*` variables, source control, and client code. Set `QUALITY_SERVICE_URL=http://127.0.0.1:8003` for Next.js.

Start the service in the activated environment:

```powershell
python -m uvicorn main:app --app-dir .\python-services\veg-quality --host 127.0.0.1 --port 8003
```

The URL in `.env.local` is server-side configuration; the Python process needs the same token in its environment. Do not bind the inference service to `0.0.0.0` unless network-level access controls are in place.

In the Next.js terminal, set the same token privately and start the existing app:

```powershell
$env:QUALITY_SERVICE_TOKEN = '<same private token used by the Python service>'
$env:QUALITY_SERVICE_URL = 'http://127.0.0.1:8003'
npm run dev
```

Replace the placeholder locally; never commit the token. These settings can instead be supplied by an ignored `.env.local` file without replacing its other existing settings.

Run the mocked service tests (no weights or Ultralytics import required):

```powershell
python -m unittest discover -s python-services\veg-quality\tests -v
```

For actual inference, keep the service running and use the authenticated Next.js farmer endpoint. The health endpoint is deliberately unauthenticated for readiness probes; class and prediction endpoints require `X-Service-Token`.

## Render deployment

Create a Render Web Service using **Docker**, leave **Root Directory** blank, set **Dockerfile Path** to `python-services/veg-quality/Dockerfile`, leave the build and start commands empty, and set **Health Check Path** to `/health`. The Docker image installs the pinned CPU-only PyTorch 2.15.0/torchvision 0.29.2 wheels, includes `models/vegqual/best.pt`, and starts one Uvicorn worker on `0.0.0.0:$PORT`.

Set these Render environment variables:

| Variable | Value |
| --- | --- |
| `QUALITY_MODEL_PATH` | `/app/models/vegqual/best.pt` |
| `QUALITY_SERVICE_TOKEN` | A high-entropy secret, also set in Vercel |
| `PORT` | Supplied by Render; do not set manually |

Set Vercel's server-only `QUALITY_SERVICE_URL` to the Render service URL and `QUALITY_SERVICE_TOKEN` to the same secret. Do not use `NEXT_PUBLIC_*` variables for the token.

Check readiness after deployment:

```powershell
curl.exe -fsS https://<quality-service>.onrender.com/health
```

Expect HTTP 200 and `"model_loaded":true`. The Docker image is CPU-only and single-worker, but free-tier memory use has not been measured.

The independent evaluation runner is `python-services\veg-quality\evaluation\evaluate_real_world.py`; its dataset contract and command are documented in the adjacent `evaluation\README.md`. The repository does not currently contain independent manually labelled evaluation images or the original dataset YAML, so no real-world metrics are available. The runner consumes recorded Gemini observations and does not call Gemini or spend API quota.

## Environment settings

| Variable | Default | Description |
| --- | --- | --- |
| `QUALITY_MODEL_PATH` | `models/vegqual/best.pt` relative to project root | Local trained weights; path resolution does not depend on working directory |
| `QUALITY_CONFIDENCE_THRESHOLD` | `0.25` | Default detector threshold, range 0–1 |
| `QUALITY_IMAGE_SIZE` | `640` | Inference size, range 32–4096 |
| `QUALITY_SERVICE_TOKEN` | unset | Required shared private service token |
| `QUALITY_MAX_UPLOAD_BYTES` | `10485760` | Upload byte limit |
| `QUALITY_MAX_IMAGE_PIXELS` | `25000000` | Decoded image pixel limit |
| `QUALITY_MAX_IMAGE_SIDE` | `10000` | Maximum width or height |

## Endpoints

- `GET /health` — readiness status, model loaded flag, and model version.
- `GET /api/quality/classes` — the verified model class mapping; requires `X-Service-Token`.
- `POST /api/quality/predict` — multipart field `file` (JPEG/PNG/WebP); optional form field `confidence` (0–1); requires `X-Service-Token`.

Prediction boxes use the oriented decoded input's pixel coordinates; the response `image` dimensions define that coordinate space. Visible freshness is detected fresh-object count divided by all detected supported objects; it is `null` when nothing is detected. It is not a weight-based, food-safety, or whole-consignment measurement. Unsupported vegetables may not be recognized.

EXIF orientation is applied before conversion to RGB and inference. For authenticated Next.js assessments, both the local YOLO service and Gemini receive the same orientation-corrected JPEG; the signed assessment remains bound to the exact original upload. Boxes are in the normalized inference image's pixel coordinates. The default detector confidence threshold is `0.25`, inference image size is `640`, and Ultralytics' default IoU threshold is `0.7` because the service does not override it. These scores are model outputs, not calibrated probabilities of correctness.

## Tests and model execution

The unit suite uses fake model outputs for endpoint/validation behavior and does not claim model inference. `httpx` is included for FastAPI's test client. Run an actual CPU inference only after installing the requirements and confirming the service reports `model_loaded: true`; capture the uploaded image, prediction response, and timing separately from the mocked test results.
