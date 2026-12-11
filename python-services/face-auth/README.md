# AgriBridge facial verification service

This experimental service uses only the three Buffalo-L ONNX models in
`models/buffalo_l`: `det_10g.onnx`, `2d106det.onnx`, and `w600k_r50.onnx`.
It does not load gender/age or 3D landmark models.

The service is intentionally local-only and binds to `127.0.0.1:8005`.
The service token and model directory are configured through environment
variables. Raw images and embeddings are held in memory only and are not
written to disk.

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
