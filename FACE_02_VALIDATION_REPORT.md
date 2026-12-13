# FACE-02 Validation Report

## Scope

FACE-02 validates the completed FACE-01 implementation without redesigning or extending it. The supplied Buffalo-L weights were not replaced or retrained. No hosted migration or biometric enrollment was performed.

## Authoritative reference comparison

The exact supplied ONNX contracts were compared with the official InsightFace reference implementations:

- [SCRFD reference](https://github.com/deepinsight/insightface/blob/master/python-package/insightface/model_zoo/scrfd.py)
- [ArcFace reference](https://github.com/deepinsight/insightface/blob/master/python-package/insightface/model_zoo/arcface_onnx.py)
- [Face alignment reference](https://github.com/deepinsight/insightface/blob/master/python-package/insightface/utils/face_align.py)
- [106-point landmark reference](https://github.com/deepinsight/insightface/blob/master/python-package/insightface/model_zoo/landmark.py)

### Confirmed defects and corrections

The initial FACE-01 implementation had these confirmed discrepancies:

1. SCRFD used BGR input. InsightFace uses RGB via `swapRB=True`.
2. SCRFD used one anchor per grid position. The 9-output `det_10g.onnx` model uses two anchors per position.
3. SCRFD used half-stride anchor centers. The reference uses integer grid coordinates multiplied by stride.
4. SCRFD centered its letterbox. The reference places the resized image at the top-left and pads the remaining pixels.
5. SCRFD NMS omitted the reference `+1` pixel terms and used the inverse comparison.
6. ArcFace used BGR input. The reference uses RGB via `swapRB=True`.
7. ArcFace used an affine three-point transform and the wrong second-eye y-coordinate. The reference uses a five-point similarity transform with destination points `51.6963` and `51.5014`.
8. The 106-point landmark path used a direct face bounding-box crop. The reference uses the 1.5x centered face transform, normalized 192x192 input, RGB conversion, and inverse affine coordinate restoration.

All confirmed discrepancies were corrected in `python-services/face-auth/face_auth/models.py`. The model weights were unchanged.

### Verified preprocessing and postprocessing

| Component | Verified behavior |
|---|---|
| SCRFD input | RGB, `(pixel - 127.5) / 128.0`, CHW, 640x640 |
| SCRFD anchors | 2 anchors at `x * stride`, `y * stride`; strides 8, 16, 32 |
| SCRFD decoding | distance-to-box and distance-to-five-point-landmark with stride multiplication |
| SCRFD letterbox | aspect-preserving top-left placement with scale-only restoration |
| SCRFD output mapping | score/bbox/kps tensors for 448/451/454, 471/474/477, 494/497/500 |
| SCRFD NMS | reference `+1` area terms and IoU threshold 0.40 |
| 106-point input | 1.5x centered transform, RGB, `(pixel - 127.5) / 128.0`, CHW, 192x192 |
| 106-point output | normalized coordinates shifted by one and scaled by 96, then inverse transformed |
| ArcFace alignment | five-point similarity transform to the 112x112 InsightFace reference geometry |
| ArcFace input | RGB, `(pixel - 127.5) / 127.5`, CHW, 112x112 |
| Recognition output | finite 512-value vector, L2 normalized |

## Isolated PostgreSQL validation

Migration `027_experimental_face_verification.sql` was tested on a fresh local PostgreSQL 17.12 cluster using:

`D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin`

The test used a random loopback port, did not use Docker, and did not connect to hosted Supabase.

Validation script:

`blockchain/test/run-face-027-validation.ps1`

Results:

- Migration executed successfully.
- 17 SQL assertions passed.
- Four actual anonymous/authenticated privilege denials passed.
- Template nonce and tag constraints passed.
- Challenge purpose and instruction constraints passed.
- RLS and direct table privileges passed.
- Only `service_role` can execute challenge RPCs.
- Account deletion cascaded to templates and challenges.
- Expired old challenges are cleaned in bounded batches of 100 before issuance.
- Ten concurrent challenge issuances produced exactly five issued and five rate-limit rejections.
- Two concurrent consumptions produced exactly one winner and one replay rejection.
- Cross-account and cross-session challenge consumption were rejected.
- Expired challenge consumption was rejected.

The migration is technically ready for owner-approved application. It remains unapplied to hosted Supabase.

## Server-side biometric security

Validated controls:

- All face routes require an authenticated Supabase account.
- Enrollment and removal require conventional password reauthentication.
- Enrollment and verification challenges are account-bound and session-bound.
- Challenge IDs are random, hashed at rest, expire after two minutes, and are single-use.
- Challenge consumption is an atomic service-only SQL RPC.
- Concurrent replay is rejected by the database.
- Cross-account and cross-session reuse is rejected.
- Consent is required before enrollment.
- Template replacement uses the account primary key and overwrites only that account's encrypted template.
- Removal deletes only the authenticated account's template.
- AES-256-GCM uses a unique 12-byte nonce and authenticated associated data binding the user and model version.
- Tampered ciphertext, wrong account binding, and wrong model binding are rejected.
- Enrollment and verification JSON requests are capped at 17 MiB; removal is capped at 16 KiB.
- Service tokens and encryption keys remain server-only.
- Face-service failure returns a safe unavailable response and leaves the normal authentication path usable.
- Face matching returns only `matched: true/false` and cannot create Supabase sessions, roles, or protected-access grants.

## Live Python service validation

The existing Python 3.13.1 virtual environment was reused.

Actual live health response from `127.0.0.1:8005`:

```json
{
  "status": "ready",
  "service": "face-auth",
  "version": "1.0.0",
  "model_version": "buffalo_l-onnx-v1",
  "models_ready": true,
  "embedding_dimensions": 512
}
```

Python test results:

- 13 tests passed.
- All three ONNX sessions loaded.
- Reference-aligned SCRFD anchors, RGB normalization, top-left letterbox, NMS, ArcFace alignment, and 106-point preprocessing passed.
- Malformed, blank, oversized, no-face, multiple-face, invalid-token, and challenge movement cases passed.

No identifiable face photographs or actual biometric enrollments were used.

## Git and deployment exclusions

Verified exclusions:

- `models/buffalo_l/det_10g.onnx`
- `models/buffalo_l/2d106det.onnx`
- `models/buffalo_l/w600k_r50.onnx`
- `python-services/face-auth/.venv/**`
- Python `__pycache__` and cache files
- `.env.local` and other `.env*` files

The non-sensitive `models/buffalo_l/model_manifest.json` is eligible for tracking. No biometric images or embeddings are tracked. Facial verification remains disabled by default through `FACE_AUTH_ENABLED=false`.

## Validation matrix

- Python focused tests: 13 passed.
- FACE-02 Node tests: 8 passed.
- Auth/login regression: 9 passed.
- FIX-01/session regression: 18 passed.
- EN/HI/MR localization: 4 passed, 1498/1498 keys represented.
- TypeScript: passed.
- Scoped ESLint: passed.
- Production build: passed.
- Isolated PostgreSQL migration validation: passed.
- `git diff --check`: passed.

## Exact environment variable formats

Application/server variables:

- `FACE_AUTH_ENABLED=true|false`
- `FACE_AUTH_SERVICE_URL=http://127.0.0.1:8005`
- `FACE_AUTH_SERVICE_TOKEN=<random token shared only by Next.js and the Python service>`
- `FACE_AUTH_ENCRYPTION_KEY=<64 hexadecimal characters for 32 bytes, or base64 for exactly 32 bytes>`
- `FACE_AUTH_KEY_VERSION=v1`
- `FACE_AUTH_MODEL_DIR=../../models/buffalo_l`

The token and encryption key must never use a `NEXT_PUBLIC_` prefix.

## Exact startup commands

Existing virtual environment:

```powershell
cd D:\AgriBridge\AgriBridge\python-services\face-auth
$env:FACE_AUTH_SERVICE_TOKEN = "<random-32-byte-token>"
$env:FACE_AUTH_MODEL_DIR = "..\..\models\buffalo_l"
.\.venv\Scripts\python.exe -m uvicorn face_auth.main:app --host 127.0.0.1 --port 8005
```

Next.js:

```powershell
cd D:\AgriBridge\AgriBridge
$env:FACE_AUTH_ENABLED = "true"
$env:FACE_AUTH_SERVICE_URL = "http://127.0.0.1:8005"
$env:FACE_AUTH_SERVICE_TOKEN = "<same-random-32-byte-token>"
$env:FACE_AUTH_ENCRYPTION_KEY = "<64-character-hex-key-or-base64-32-byte-key>"
$env:FACE_AUTH_KEY_VERSION = "v1"
npm run dev
```

## Remaining limitations

- The recognition threshold remains provisional and is not calibrated against representative genuine/impostor captures.
- Head-movement checks are experimental replay resistance, not validated liveness.
- Buffalo-L does not provide validated presentation-attack detection.
- No recognition accuracy, false acceptance rate, false rejection rate, or liveness performance is claimed.
- Model redistribution permissions remain unresolved.
- Production key rotation, backup policy, retention policy, and owner-approved migration application remain operational blockers.
- No hosted migration was applied.
