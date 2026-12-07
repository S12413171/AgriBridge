# ML-8B Hardening Report

## Exact changes made

- Reworked `src/lib/market-prices/sync.ts` to use a database lease, owner-checked ingestion and finalization RPCs, explicit per-commodity run statuses, safe bounded error summaries, and overall success reporting for CLI exit handling.
- Added `src/lib/market-prices/lease.ts` for lease acquisition, periodic renewal, lease-loss detection, and owner-checked release.
- Added `src/lib/market-prices/hosted-safety.ts` to require explicit hosted-write authorization and validate `SUPABASE_EXPECTED_PROJECT_REF` against the Supabase URL before any non-dry-run synchronization.
- Hardened `src/lib/market-prices/agmarknet.ts` with SHA-256 source identities, conflicting-duplicate rejection, incomplete-page accounting, partial-page failure reporting, 15-second request/body timeouts, and a four-hour overall synchronization deadline. The sync-only Supabase client has a 20-second request timeout.
- Corrected `supabase/migrations/023_agmarknet_market_price_observations.sql` in place. Migration 023 has not been applied anywhere.
- Updated `scripts/sync-agmarknet.ts`, added `scripts/check-agmarknet-target.ts`, and added 17 focused regression tests in `scripts/agmarknet.test.mjs`.
- Hardened `.github/workflows/agmarknet-sync.yml` with database-lock-compatible concurrency, a project-validation step, a 270-minute timeout, least-privilege `contents: read`, and independent activation gates.
- Updated `.env.example` and the relevant `package.json` scripts. No UI, ML model, historical data, unrelated application flow, or blockchain artifact was changed.

## Final migration 023 design

Migration 023 creates three tables:

- `agricultural_market_price_observations` stores source identity, all original source names, full source payload, normalized district/market/commodity values, variety and grade, reporting date, source min/max/modal values, unverified unit, ingestion time, and last synchronization time. A unique SHA-256 identity is derived from the exact source, state, district, market, commodity, variety, grade, and reporting date. Price corrections therefore update that same row. Exact spelling variants remain separate identities, and market branches, varieties, and grades are never merged by fuzzy matching.
- `market_price_sync_runs` stores owner UUID, commodity, `running | succeeded | partial | failed`, timestamps, safe error summary, and accounting summary. A valid empty response is `succeeded`; an API failure before any page is `failed`; incomplete pages, rejected records, or conflicts are `partial`.
- `market_price_sync_lease` stores the single AGMARKNET lease owner and expiration. Acquisition serializes through a transaction advisory lock and row lock.

The migration exposes lease, ingestion, and run-finalization operations through `SECURITY DEFINER` functions with an empty search path. Execution is revoked from `PUBLIC`, `anon`, and `authenticated`, and granted only to `service_role`. Direct `service_role` writes to observation rows and direct access to the lease are revoked; writes pass through the lease-verifying ingestion function. Authenticated users retain read-only observation access through RLS. Sync-run access is limited to the server role. Function, sequence, and table grants are explicitly restricted.

## Security and concurrency controls

- The lease lasts 120 seconds and renews every 30 seconds. Each ingestion batch and run finalization checks the current owner and non-expired lease while locking its row. A stale worker cannot commit after lease loss.
- Expired leases mark unfinished runs failed before the next owner takes over. Normal release also fails any unfinished owned run before releasing the lease. If the process stops without release, the next lease acquisition recovers its `running` rows.
- Manual writes to a hosted project require `AGMARKNET_ALLOW_HOSTED_WRITES=true`, `SUPABASE_EXPECTED_PROJECT_REF`, an HTTPS Supabase URL whose project subdomain matches that reference, and the server-only service-role key. Local Supabase writes remain available without hosted authorization. Dry-run bypasses all Supabase target checks and storage creation.
- The API key and service-role key are not printed or returned. Error messages have URLs, configured secrets, and control characters removed and are length limited.
- The workflow remains disabled by default. Both `AGMARKNET_SYNC_ENABLED=true` and `AGMARKNET_ALLOW_HOSTED_WRITES=true`, plus a nonempty expected project reference, are required before its job can run. It validates the actual URL before syncing.
- One page request is limited to 15 seconds, transient retries are bounded to three attempts with bounded backoff, and pagination is capped at 20 pages per commodity. The process deadline is four hours, below the workflow’s 270-minute timeout. When pagination or an API request is incomplete, the run records the missing count where available and exits unsuccessfully; received valid rows may still be ingested as a partial result.

## Source corrections and conflicts

Identity excludes prices but includes exact original source naming and date. The database unique constraint and RPC upsert update min/max/modal values and source payload for later corrections without creating another row. Existing/new/changed/unchanged counts are determined within the serialized lease transaction. Identical observations still refresh `last_synchronized_at` while remaining counted as unchanged. Exact repeated records in one response collapse to one. If records share an identity but disagree on prices, every record in that identity group is rejected and none is written. Distinct source spellings and market branches remain separate for review. Invalid rows and conflicting groups are accounted as rejected. Empty or failed responses never delete observations.

## Price units

The existing `price_unit = 'unverified'` behavior is preserved, and no INR/kg conversion is introduced. A future migration may add a controlled verified-unit value and a unit-evidence record keyed by authoritative source, commodity, variety, market scope, and effective dates. Only independently verified mappings should be added; legacy values should remain unverified unless the returned record can be joined to authoritative unit metadata. Conversion should be exposed as a derived value with recorded conversion basis and must never replace source prices.

## Regression tests and validation

- `npx tsc --noEmit` — passed.
- Targeted ESLint for the changed market-price modules and scripts — passed.
- Focused regression suite — 18 passed. It covers source corrections, branch/variety/grade identity, conflicting duplicates, incomplete pagination and partial API failure, empty vs failed runs, inserted vs updated accounting, concurrent lease rejection, owner checks, expiry recovery, lost-lease write prevention, hosted project mismatch/authorization, dry-run independence, access grants, request and process timeout bounds, and unit preservation.
- Tests ran with a one-off Node preload because this Windows environment’s normal `tsx` startup fails at `os.userInfo()` with `uv_os_get_passwd returned ENOMEM`:

  ```powershell
  node --import "data:text/javascript,import os from 'node:os'; os.userInfo = () => ({ username: 'codex' })" --conditions=react-server --import tsx --test scripts/agmarknet.test.mjs
  ```

- No local PostgreSQL server was available. `psql` and Docker are absent; the installed Supabase CLI could not start because its telemetry initialization attempted to write outside the permitted workspace. Database permissions and SQL invariants therefore have focused migration contract tests but were not exercised against PostgreSQL.
- A new production build attempt stopped before compilation because access to an existing `.next/cache/turbopack` metadata file was denied. No build cache was deleted and no font or UI configuration was changed. The owner’s prior successful build remains the existing build verification.
- Migration 023 was not applied, no hosted database was contacted or written, and no live synchronization or scheduled workflow was run.

## Commands and environment

Manual dry-run (fetches and validates but does not use Supabase):

```powershell
npm run market-prices:sync -- --dry-run
```

Authorized hosted synchronization, only after migration 023 is reviewed and applied to the approved target and the owner authorizes the write:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'https://<expected-project-ref>.supabase.co'
$env:SUPABASE_EXPECTED_PROJECT_REF = '<expected-project-ref>'
$env:AGMARKNET_ALLOW_HOSTED_WRITES = 'true'
npm run market-prices:sync
```

Required environment values are `AGMARKNET_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_EXPECTED_PROJECT_REF`, and `AGMARKNET_ALLOW_HOSTED_WRITES`. Dry-run only requires `AGMARKNET_API_KEY`. `NEXT_PUBLIC_SUPABASE_ANON_KEY` remains an application requirement but is not used by the sync CLI.

To run the preflight against that same approved target before writing:

```powershell
npm run market-prices:check-target
```

The workflow needs repository secrets `AGMARKNET_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, and variables `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_EXPECTED_PROJECT_REF`, `AGMARKNET_ALLOW_HOSTED_WRITES`, and `AGMARKNET_SYNC_ENABLED`. The last two should remain `false` until explicit owner approval. No workflow activation was performed.

## Remaining limitations

- The corrected migration is still pending review and hosted application. No hosted permissions or RPC behavior has been verified.
- The lease and permission tests use an in-memory concurrency model and migration contract assertions because PostgreSQL tooling was unavailable; run migration 023 against an isolated local Supabase/PostgreSQL instance before hosted deployment.
- Supabase project-reference validation supports standard `<project-ref>.supabase.co` URLs. Custom Supabase domains are rejected until an explicit safe mapping is implemented.
- Exact source spellings intentionally remain distinct. A future audited reconciliation may report likely aliases, but must not automatically merge them.
- Price units remain unverified per observation, with no conversion.
