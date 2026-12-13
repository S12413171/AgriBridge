# AgriBridge Recovery and Deployment Guide

## 1. Required accounts and local tools

Preserve owner access to GitHub, Supabase, Vercel, Render, Google AI, and the AGMARKNET/data.gov.in provider account. Install Git, Node.js 22, npm, Python 3.13, PowerShell 7 or Windows PowerShell, the Supabase CLI, and GPG or another approved encryption tool.

Never store secrets in Git. Store credentials in an owner-controlled password vault and import only to ignored `.env.local` or platform secret settings.

## 2. Source recovery

```powershell
git clone https://github.com/S12413171/AgriBridge.git
Set-Location .\AgriBridge
npm ci
Copy-Item ..\recovered\.env.example .env.example
Copy-Item ..\recovered\.env.local .env.local
```

The `.env.local` file must remain ignored. Restore only the environment names documented in `.env.example`, and use newly regenerated credentials if any previous secret may have been exposed.

## 3. Database recovery

Before restoring a database:

1. Create a disposable recovery Supabase project.
2. Run `npx supabase migration list --remote`.
3. Reconcile the remote ledger with `supabase/migrations/001_initial_schema.sql` through `032_farmer_assigned_verification_point_read.sql`.
4. Migration 025 is absent and must not be invented or restored.
5. Restore the schema and approved data from a Supabase-managed backup or approved export.
6. Re-run migration tests only after setting `SUPABASE_ALLOW_HOSTED_TESTING=false` by default.
7. Confirm RLS, auth users, Storage buckets, service-role privileges, and migration ledger.

Database dumps and private application data must remain outside Git and outside ordinary backups. Exported seed data is not production data. Biometric templates and face encryption keys must be recovered separately and never committed.

## 4. Model and restricted data recovery

Restore:

- `models/price-forecast/` three manifest-verified joblib artifacts.
- `models/vegqual/best.pt`.
- `models/buffalo_l/` ONNX weights and manifest.
- `models/face_landmarker.task`.
- The external ML workspace if authorized: scripts, notebooks, reports, and data under `D:\AgriBridge-ML`.

The historical forecast parquet is restricted until written redistribution authorization is documented. It must not be placed in Git or public Storage. Do not enable `HISTORICAL_RESEARCH_PUBLIC_ACCESS`.

For the face system, restore `FACE_AUTH_ENCRYPTION_KEY` and `FACE_AUTH_KEY_VERSION` together. Losing or changing the key cannot preserve existing encrypted templates.

## 5. Backup automation

Create an ordinary and separate restricted backup:

```powershell
& .\scripts\Create-AgriBridgeBackup.ps1 `
  -Destination 'D:\AgriBridge-Backups' `
  -IncludeGit `
  -IncludeRestricted `
  -IncludeExternalResearch
```

Encrypt the restricted partition with the owner's GPG public key:

```powershell
& .\scripts\Create-AgriBridgeBackup.ps1 `
  -Destination 'D:\AgriBridge-Backups' `
  -IncludeGit `
  -IncludeRestricted `
  -IncludeExternalResearch `
  -GpgRecipient 'OWNER-KEY-FINGERPRINT'
```

The script never deletes originals. It excludes `node_modules`, `.next`, virtual environments, caches, build output and secrets from the ordinary archive. It creates SHA-256 inventories and backup verification JSON under `manifests/`.

Copy the ordinary archive and encrypted restricted archive to at least two separate owner-controlled locations. Do not use another laptop folder as the only backup.

## 6. Verify backup recovery

1. Compare archive SHA-256 values with `manifests\backup-verification.json`.
2. Import the restricted GPG archive from another computer owned by the project owner.
3. Restore a copy to a temporary directory.
4. Compare the restored restricted files with `manifests\restricted-inventory.csv`.
5. Restore Git source and run `npm ci`.
6. Run `npx tsc --noEmit`.
7. Run `npm run build`.
8. Restore and verify one disposable Supabase database.
9. Restore and verify model hashes against their tracked manifests.

Do not delete the laptop copy until recovery is proven.

## 7. Service deployment

### Supabase

1. Link the approved project.
2. Verify migration ledger.
3. Apply no migration until a reviewed migration plan is approved.
4. Confirm RLS and face-template integrity.

### Vercel

Set only approved server variables:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `GEMINI_API_KEY`
- `QUALITY_SERVICE_URL`
- `QUALITY_SERVICE_TOKEN`
- `FACE_AUTH_ENABLED`
- `FACE_AUTH_SERVICE_URL`
- `FACE_AUTH_SERVICE_TOKEN`
- `FACE_AUTH_ENCRYPTION_KEY`
- `FACE_AUTH_KEY_VERSION`
- `PRICE_FORECAST_SERVICE_URL`
- `PRICE_FORECAST_SERVICE_TOKEN`

Keep `HISTORICAL_RESEARCH_PUBLIC_ACCESS=false`, demo flags false, hosted writes false, and RAG/hosted ingestion disabled unless separately approved.

### Render

The current forecast Dockerfile expects both models and the restricted historical parquet. A model-only/persistence fallback requires a separately prepared model-only Docker/artifact mode and must not include the dataset.

The service token must match Vercel. Health can be checked with:

```powershell
curl.exe -fsS https://<forecast-service>/health
```

Do not expose the token through `NEXT_PUBLIC_*`.
