# Isolated MediaPipe liveness service

This isolated sidecar uses MediaPipe Face Landmarker blendshapes for basic
open-closed-open blink liveness checks. It does not identify a person, persist
images, or replace the Buffalo-L service on port 8005.
Live observations use bounded batches of at most 16 frames sampled at roughly
70 ms intervals. The model is loaded once at startup, and inference is
serialized to avoid concurrent model work. Face-region brightness retains the
40-220 liveness range. Sharpness is reported for frame selection but does not
reject liveness observations; Buffalo-L retains its 40-220 brightness and
20 sharpness checks for identity frames.

## Render Docker deployment

Create a Render Web Service using the Docker runtime. Keep the repository root
as the root/build context so the Dockerfile can copy
`models/face_landmarker.task`. Set **Dockerfile Path** to
`python-services/face-liveness/Dockerfile`, **Health Check Path** to `/health`,
and leave **Docker Command** empty so the image's Uvicorn command is used.
The image installs the Linux graphics/runtime libraries needed by MediaPipe
and OpenCV and starts one worker on `0.0.0.0` using Render's `PORT`.

Set `FACE_LIVENESS_SERVICE_TOKEN` in Render to the same private token configured
as `FACE_LIVENESS_SERVICE_TOKEN` on the Buffalo-L service. The existing
`FACE_AUTH_SERVICE_TOKEN` fallback remains supported. `PORT` is supplied by
Render; `FACE_LIVENESS_MODEL_PATH` is optional and defaults to the model baked
into the image at `/app/models/face_landmarker.task`. Do not add tokens to the
Dockerfile or repository.

Use Python 3.13 in a separate environment so its OpenCV dependency cannot
replace `opencv-python-headless` in the Buffalo-L environment.

```powershell
$repo = "D:\AgriBridge\AgriBridge"
Set-Location "$repo\python-services\face-liveness"
py -3.13 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
New-Item -ItemType Directory -Force "$repo\models" | Out-Null
Invoke-WebRequest `
  -Uri "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task" `
  -OutFile "$repo\models\face_landmarker.task"
$env:FACE_AUTH_SERVICE_TOKEN = "<same-local-service-token-used-by-face-auth>"
& .\.venv\Scripts\python.exe -m uvicorn face_liveness.main:app --host 127.0.0.1 --port 8006
```

In a second PowerShell window, start the Buffalo-L service with the same
`FACE_AUTH_SERVICE_TOKEN` and its existing isolated environment on port 8005.
The liveness sidecar accepts only authenticated requests and keeps frame bytes
in memory for inference.
