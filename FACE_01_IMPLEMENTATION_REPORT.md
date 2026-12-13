# FACE-01 Implementation Report

## Scope and safety

FACE-01 adds optional, consent-based facial verification for an already authenticated AgriBridge account. It does not replace email/password authentication, does not create Supabase sessions from a face match, and does not expose facial verification as MFA or a production authentication factor.

The implementation preserves the existing Supabase auth architecture, FIX-01 session behavior, drafts, marketplace, logistics, blockchain, AI, and multi-supplier procurement work. The completed MULTI-01 implementation was not reviewed or modified.

No hosted database records were created or modified. Proposed migration `027_experimental_face_verification.sql` was not applied. No user biometric data was enrolled. No commit, push, or deployment was performed.

## Architecture

The implementation has four boundaries:

1. Browser UI at `/settings/security` captures webcam frames only after explicit user interaction.
2. Next.js server routes authenticate the Supabase user, reauthenticate for enrollment/removal, issue and consume challenges, encrypt templates, and proxy inference.
3. A local FastAPI service at `127.0.0.1:8005` performs ONNX Runtime inference and returns only embeddings or a minimal match result.
4. Supabase stores encrypted templates and challenge state in tables inaccessible to `anon` and `authenticated`.

The browser never receives an embedding or encrypted template. Raw webcam images remain in component memory and are sent to the Next.js server only for the active challenge.

## Python service and model contracts

Service location:

`python-services/face-auth/`

The service loads only:

- `det_10g.onnx`
- `2d106det.onnx`
- `w600k_r50.onnx`

It does not load `genderage.onnx` or `1k3d68.onnx`.

Actual ONNX Runtime contracts:

| Model | Input | Output |
|---|---|---|
| `det_10g.onnx` | `input.1`, float32 `[1, 3, ?, ?]` | score/bbox/kps tensors for strides 8, 16 and 32: `448/451/454`, `471/474/477`, `494/497/500` |
| `2d106det.onnx` | `data`, float32 `[None, 3, 192, 192]` | `fc1`, float32 `[1, 212]` |
| `w600k_r50.onnx` | `input.1`, float32 `[None, 3, 112, 112]` | `683`, float32 `[1, 512]` |

Detector preprocessing:

- Letterbox resize to 640×640 while preserving aspect ratio.
- RGB channel order, matching InsightFace `blobFromImage(..., swapRB=True)`.
- `(pixel - 127.5) / 128.0`.
- CHW tensor layout.
- Anchor centers `x * stride` with two anchors per grid position for strides 8, 16 and 32.
- Distance decoding for boxes and 5-point landmarks.
- Confidence threshold `0.50`.
- InsightFace-compatible NMS with `+1` pixel area terms and threshold `0.40`.
- Exactly one retained face is required.
- Minimum face dimension is 80 pixels.

Landmark preprocessing:

- Face crop resized to 192×192.
- RGB channel order.
- `(pixel - 127.5) / 128.0`.
- CHW tensor layout.
- The 106-point model is loaded and invoked for face-crop validation.

Recognition preprocessing:

- SCRFD 5-point affine alignment to the 112×112 ArcFace reference geometry.
- RGB channel order.
- `(pixel - 127.5) / 127.5`.
- CHW tensor layout.
- Output is checked for 512 finite values and L2-normalized.

The service rejects malformed images, empty/oversized uploads, dimensions above 4096 pixels or 8 million pixels, missing/multiple faces, low-confidence detections, small faces, blur, unsuitable lighting, invalid embeddings, inconsistent frame sequences, and repeated capture frames.

## Python dependencies

The dedicated virtual environment uses Python 3.13.1 and:

- FastAPI 0.116.1
- Uvicorn 0.35.0
- Pydantic 2.11.7
- ONNX Runtime 1.23.2
- NumPy 2.2.6
- OpenCV headless 4.12.0.88
- python-multipart 0.0.20
- pytest 8.4.2
- httpx 0.28.1

The service uses bounded CPU inference concurrency (`2`) and explicit ONNX Runtime thread settings (`2` intra-op, `1` inter-op).

## Model manifest and weights

`models/buffalo_l/model_manifest.json` records:

- `det_10g.onnx`: 16,923,827 bytes, SHA-256 `5838F7FE053675B1C7A08B633DF49E7AF5495CEE0493C7DCF6697200B85B5B91`
- `2d106det.onnx`: 5,030,888 bytes, SHA-256 `F001B856447C413801EF5C42091ED0CD516FCD21F2D6B79635B1E733A7109DBF`
- `w600k_r50.onnx`: 174,383,860 bytes, SHA-256 `4C06341C33C2CA1F86781DAB0E829F88AD5B64BE9FBA56E56BC9EBDEFC619E43`

The manifest explicitly states that hashes establish local integrity only, not upstream authenticity or licensing. Model weights and `.venv` remain ignored by Git.

## Enrollment and verification

Enrollment:

1. User explicitly consents.
2. User reauthenticates with the current password.
3. Server issues a 2-minute account/session-bound challenge.
4. Browser starts the camera after user interaction.
5. Server-randomized instruction sequence captures center, left and right frames.
6. Python validates face quality, consistency and challenge movement.
7. The 512-value embedding is normalized and returned only to the Next.js server.
8. The server encrypts it with AES-256-GCM and stores it with consent/model/key metadata.

Verification:

1. Authenticated account starts verification.
2. Server issues a fresh account/session-bound challenge.
3. Three fresh frames are captured.
4. Python validates the sequence and extracts a normalized embedding.
5. The server decrypts only its own account template and performs a one-to-one comparison.
6. The browser receives only `matched: true/false`.

No one-to-many search is implemented.

## Database migration and access controls

Migration `027_experimental_face_verification.sql` creates:

- `face_verification_templates`
- `face_verification_challenges`

The template table contains only:

- authenticated user reference
- encrypted template
- 12-byte nonce
- 16-byte authentication tag
- key version
- model version
- consent version/timestamp
- enrollment/update timestamps
- last verification timestamp

Both tables have RLS enabled, explicit deny policies for `anon` and `authenticated`, and no client grants. `service_role` is the only application role granted table access.

Challenge records contain a SHA-256 challenge hash, session hash, purpose, instruction array, expiry, consumption timestamp and bounded attempt count. Challenges are account-bound, expire after two minutes, are single-use, and are rate-limited to five issuance attempts per account in ten minutes. The limit is enforced atomically in a service-only PostgreSQL function using a per-user row lock, preventing concurrent requests from bypassing the window.

The migration was not applied to hosted Supabase.

## Encryption and key handling

Templates are encrypted using AES-256-GCM with a server-only 32-byte key from `FACE_AUTH_ENCRYPTION_KEY`. A unique 12-byte nonce is generated per enrollment/replacement. Associated data binds the ciphertext to:

- fixed format/version
- authenticated user ID
- model version

The authentication tag is verified before plaintext is accepted. Tampered ciphertext, wrong account binding and wrong model binding are rejected.

Key rotation requires a controlled re-encryption pass using the prior key, updating `encryption_key_version`, and retaining old keys only until every record is migrated. Backups containing encrypted templates remain sensitive and must be protected with the same operational controls as the key material. The application does not store raw photographs or plaintext embeddings.

Deletion removes the encrypted template. Enrollment and removal require recent conventional password reauthentication. Consent is stored as an explicit version and timestamp. No retention period is configured automatically; production operators must define retention and deletion policy before enabling the feature.

## Challenge and liveness limitations

The challenge flow uses server-issued unpredictable challenge IDs and randomized left/right instruction order. It validates head movement from SCRFD landmarks and checks consistency across three frames. This is an experimental replay-resistance measure only.

It does not establish validated liveness. Blink detection, head movement, or this implementation cannot reliably prevent photographs, screen replay, injected video, prerecorded captures, or deepfake attacks. The UI and report explicitly describe the feature as experimental and not as MFA.

The recognition threshold is provisionally set to `0.50` cosine similarity. It is not calibrated against representative genuine/impostor distributions and must not be interpreted as an accuracy guarantee.

## Validation results

Actual model loading and Python tests:

- 8 Python tests passed.
- All three model sessions loaded with the inspected contracts.
- Health endpoint reported ready and 512-dimensional embeddings.
- Invalid service token returned 401.
- Blank-image/no-face rejection passed.
- Multiple-face rejection passed.
- Malformed and oversized-image rejection passed.
- 112×112 alignment geometry passed.
- Challenge movement validation passed.
- 512-dimensional normalized comparison and dimension checks passed.

FACE-01 Node tests:

- 7 tests passed.
- AES-GCM owner/model binding passed.
- Tampered ciphertext rejection passed.
- Camera track cleanup passed.
- Enrollment reauthentication enforcement passed.
- Consent enforcement passed.
- Challenge rate-limit reporting passed.
- Service-unavailable fallback passed.
- Migration access-control assertions passed.

Existing regressions:

- Auth/login: 9 passed.
- FIX-01 stabilization: 18 passed.
- Localization: 4 passed, with 1498/1498 keys represented in EN/HI/MR.

TypeScript, ESLint, and production build passed. The production build generated `/settings/security` and all five face-auth API routes.

No consented same-person/different-person captures were available, so recognition accuracy, false acceptance, false rejection and liveness performance were not measured or invented.

## Manual webcam testing

1. Configure `FACE_AUTH_ENABLED=true`, a local service token, and a 32-byte encryption key in an ignored environment file.
2. Start the Python service with the commands below.
3. Start Next.js.
4. Sign in with a conventional account.
5. Open `/settings/security`.
6. Confirm the service is available, consent to enrollment, enter the current password, and start enrollment.
7. Allow camera permission and complete the center, left/right and remaining challenge captures in even lighting.
8. Verify that enrollment status appears and that no biometric template is visible in browser storage or network responses.
9. Run verification, then test mismatch/retry guidance using a different person only with that person's explicit consent.
10. Remove the template using the current password.
11. Repeat denial, unavailable camera, unsupported browser, challenge expiry and logout cases.

## Exact local startup commands

Python service:

```powershell
cd D:\AgriBridge\AgriBridge\python-services\face-auth
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
$env:FACE_AUTH_SERVICE_TOKEN = "<random-32-byte-token>"
$env:FACE_AUTH_MODEL_DIR = "..\..\models\buffalo_l"
uvicorn face_auth.main:app --host 127.0.0.1 --port 8005
```

Next.js:

```powershell
cd D:\AgriBridge\AgriBridge
$env:FACE_AUTH_ENABLED = "true"
$env:FACE_AUTH_SERVICE_URL = "http://127.0.0.1:8005"
$env:FACE_AUTH_SERVICE_TOKEN = "<same-random-32-byte-token>"
$env:FACE_AUTH_ENCRYPTION_KEY = "<64-character-hex-key-or-base64-32-byte-key>"
npm run dev
```

## Remaining deployment blockers

- Migration `027` requires owner review and explicit application before any hosted use.
- Buffalo-L model permissions and redistribution terms remain unresolved; weights must not be publicly hosted or redistributed without applicable permission.
- The threshold has not been calibrated with representative genuine/impostor captures.
- Liveness and presentation-attack resistance have not been independently validated.
- Production key management, rotation operations, backup policy and retention policy are not yet established.
- The feature remains disabled by default and must stay disabled until these blockers are resolved.

## Git diff summary

Added:

- Python face service, requirements, README, model manifest and focused tests.
- `027_experimental_face_verification.sql`.
- Server-only face-auth configuration, encryption, challenge, service proxy, and camera helpers.
- Five face-auth API routes.
- Authenticated `/settings/security` page and reusable webcam settings component.
- FACE-01 Node regression tests.
- Environment placeholders and localized EN/HI/MR content.

Modified:

- Existing role layouts to add a security-settings navigation entry.
- `package.json` to add `test:face-auth`.
- `.gitignore` to keep Buffalo-L weights ignored while tracking the manifest.
- `.env.example` to document server-only facial verification configuration.

The repository already contained unrelated modified/untracked files. Those files were preserved and not changed as part of FACE-01.
