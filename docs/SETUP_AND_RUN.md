# AgriBridge Setup and Run Guide

## Requirements

- Windows with PowerShell
- Node.js/npm compatible with the lockfile and installed Next.js 16
- Python 3 for the optional FastAPI services
- A Supabase project for real authentication/database operations

The repository uses npm (`package-lock.json`). Keep the lockfile and use npm; do not substitute another package manager.

## Install and run the Next.js application

From PowerShell:

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
npm ci
Copy-Item .env.example .env.local
```

Edit `.env.local` locally and enter the values for your own development Supabase project. Do not commit `.env.local` or share service-role credentials.

Start the development server:

```powershell
npm run dev
```

Open `http://localhost:3000`. For production validation:

```powershell
npx tsc --noEmit
npm run lint
npm run build
npm start
```

For the physical-verification logistics change, targeted ESLint, production build, and the focused Node test suites pass. Full-project lint and live PostgreSQL integration tests were not run for that change.

## Environment variables

Set these in `.env.local`:

| Name | Use |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL; used by application Supabase clients. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/publishable key; browser-facing client key, still subject to RLS. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key used by admin auth/profile APIs. Never expose this as a `NEXT_PUBLIC_` variable. |
| `NEXT_PUBLIC_APP_URL` | Optional local application URL placeholder; current TypeScript source does not read it. |
| `NEXT_PUBLIC_APP_NAME` | Optional compatibility placeholder; current TypeScript source does not read it. `.env.example` uses `AgriBridge`. |
| `NEXT_PUBLIC_AGRIBRIDGE_ENABLE_DEMOS` | Set to `true` only for isolated non-production demo tools and credentials; defaults to disabled. |
| `DEMAND_FORECASTING_SERVICE_URL` | Forecast service URL; required for forecasting. No local or synthetic fallback is used. |
| `DEMAND_FORECASTING_SERVICE_TOKEN` | Private server-to-server token; must match the demand service and contain at least 32 characters. |
| `ROUTE_OPTIMIZATION_SERVICE_URL` | Optional route service URL; the application currently computes persisted-order routes through its own logistics API. |
| `ROUTE_OPTIMIZATION_SERVICE_TOKEN` | Private token required by the standalone route-optimization service. |
| `AGRIBRIDGE_CORS_ORIGINS` | Comma-separated browser origins allowed by the Python services; defaults to `http://localhost:3000`. |
| `AGRIBRIDGE_ENVIRONMENT` | Python service deployment mode; defaults to `production`. |
| `AGRIBRIDGE_ENABLE_DEMO_FORECASTS` | Must explicitly be `true` in a non-production Python process to enable illustrative demand values. |
| `AGRIBRIDGE_ENABLE_DEMO_SERVICES` | Must explicitly be `true` in a non-production Python process to enable heuristic route calculations. |
| `QUALITY_SERVICE_URL` | YOLO quality service URL; default is `http://127.0.0.1:8003`. |
| `QUALITY_SERVICE_TOKEN` | Shared server-to-server token used by the YOLO service and server-signed image assessment proofs. Keep it private and at least 32 characters. |
| `OSRM_ROUTING_URL` | Optional OSRM-compatible road-routing base URL; defaults to `https://router.project-osrm.org`. Use a managed or self-hosted provider for production volume. |

`NODE_ENV` is set by Next.js for normal development/build/start commands; it generally does not need to be added manually.
Python demo services require a configured service token, explicit demo enablement, and a non-production environment. Their outputs are illustrative, not live demand, route distance, or cost evidence. Road routing and map tiles make external requests. OSRM route/table responses are cached for one hour. The public OSRM project endpoint is best-effort and intended only for low-volume demonstrations; it has no SLA or live traffic data. OpenStreetMap/CARTO attribution is shown on the map. Do not bulk-download tiles or assume vehicle tracking.

Enable Supabase email confirmations and configure a working confirmation-email provider before accepting registrations. The registration API uses Supabase Auth sign-up so Supabase sends the confirmation email; it does not auto-confirm email addresses.

## Supabase setup and migration caution

Use only a disposable local Supabase project for security tests. Apply every migration in numeric order. Logistics requires migrations 013 and 014; physical verification requires migration 015 after 014. Never edit an applied migration or run a reset against a shared project.

1. `supabase/migrations/001_initial_schema.sql`
2. `supabase/migrations/002_rls_policies.sql`
3. `supabase/migrations/003_seed_data.sql`
4. `supabase/migrations/004_atomic_orders_and_security.sql`
5. `supabase/migrations/005_database_security_and_order_integrity.sql`
6. `supabase/migrations/006_rls_and_hosted_testing_security.sql`
7. `supabase/migrations/007_service_role_privileges.sql`
8. `supabase/migrations/008_application_role_privileges.sql`
9. `supabase/migrations/009_products_owner_policy_column_privilege_fix.sql`
10. `supabase/migrations/010_atomic_order_unnest_fix.sql`
11. `supabase/migrations/011_atomic_order_alias_and_integrity_fix.sql`
12. `supabase/migrations/012_product_images_quality_and_farmer_order_views.sql`
13. `supabase/migrations/013_order_references_lifecycle_and_logistics.sql`
14. `supabase/migrations/014_dispatch_route_snapshots.sql`
15. `supabase/migrations/015_physical_consignment_verification.sql`

The linked production migration ledger was checked read-only on 2026-12-01: migrations 001–013 are recorded as applied and 014 is not. This explains the dispatch RPC-not-found failure. No remote migration was run. Apply 014 and then 015 through the project's approved deployment process before using physical verification or final dispatch.

Migration 015 creates a private `agribridge-consignments` Storage bucket. It also adds database-enforced dispatch gating and append-only verification events; application changes alone do not enable these protections.

The SQL demo seed creates `public.users` records but not Supabase Auth identities. For a local demo, apply `scripts/seed-demo-data.sql`, then set the local URL and service-role key from `supabase status` and run:

```powershell
node scripts/seed-demo-auth.mjs
```

The setup script rejects non-local Supabase URLs, creates only missing demo Auth users, never changes an existing Auth password, and links the Auth UUID to `public.users.id`.

### Isolated security verification

These commands are provided for a disposable local database only. `supabase db reset` is destructive to the local Supabase database; do not point it at a shared or production project.
Run `supabase init` once because this repository does not include a Supabase CLI configuration.

```powershell
supabase init
supabase start
supabase db reset
supabase status
$env:SUPABASE_URL = 'http://127.0.0.1:54321'
$env:NEXT_PUBLIC_SUPABASE_URL = $env:SUPABASE_URL
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = '<anon key from supabase status>'
$env:SUPABASE_SERVICE_ROLE_KEY = '<service_role key from supabase status>'
$env:SUPABASE_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
psql $env:SUPABASE_DB_URL -v ON_ERROR_STOP=1 -f scripts/seed-demo-data.sql
node scripts/seed-demo-auth.mjs
psql $env:SUPABASE_DB_URL -v ON_ERROR_STOP=1 -f supabase/tests/005_database_security_test.sql
psql $env:SUPABASE_DB_URL -v ON_ERROR_STOP=1 -f supabase/tests/006_seed_idempotency_test.sql
npm run test:security:concurrency
```

The SQL test files assert database-side authorization, write restrictions, rollback, duplicate-line handling, idempotency replay/conflicts, buyer verification, status transitions, cancellation, Auth identity matching, and repeated-seed counts. The concurrency script creates and deletes only its uniquely named test product and related orders in the local database. Logistics, order-lifecycle, marketplace, and supplier-matching Node tests cover application-level route, fallback, and workflow contracts. No database tests were run while preparing the physical-verification changes; a passing TypeScript, build, or Node test does not verify database security.

## Optional Python services

Run each service in a separate PowerShell window. Creating `.venv` locally is optional and does not alter or delete project files; do not commit the virtual environment.

Demand forecasting:

```powershell
Set-Location 'D:\AgriBridge\AgriBridge\python-services\demand-forecasting'
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py
```

The service listens on port `8001`.

Route optimization:

```powershell
Set-Location 'D:\AgriBridge\AgriBridge\python-services\route-optimization'
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py
```

The service listens on port `8002`.

Both services identify their current algorithms as demo implementations. The Next.js API routes include demo fallbacks; those fallbacks must not be treated as evidence of trained-model output or persisted business transactions.

## Verification commands

Python syntax check without creating `__pycache__`:

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
python -c "import ast,pathlib; files=list(pathlib.Path('python-services').rglob('*.py')); [ast.parse(p.read_text(encoding='utf-8'), filename=str(p)) for p in files]; print(f'Python syntax OK: {len(files)} files')"
```

No automated unit/integration test runner is currently configured. Supabase-dependent flows require an isolated configured project and should not be tested against production data.
