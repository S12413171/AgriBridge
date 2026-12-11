# Isolated MediaPipe liveness service

This local-only sidecar uses MediaPipe Face Landmarker blendshapes for basic
open-closed-open blink liveness checks. It does not identify a person, persist
images, or replace the Buffalo-L service on port 8005.
Live observations use bounded batches of at most 16 frames sampled at roughly
70 ms intervals. The model is loaded once at startup, and inference is
serialized to avoid concurrent model work. Face-region brightness retains the
40-220 liveness range. Sharpness is reported for frame selection but does not
reject liveness observations; Buffalo-L retains its 40-220 brightness and
20 sharpness checks for identity frames.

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
The liveness sidecar accepts only authenticated local requests and keeps frame
bytes in memory for inference.
