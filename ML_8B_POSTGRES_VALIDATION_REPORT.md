# ML-8B.1 PostgreSQL 17.12 Validation Report

**Result:** Passed against a fresh, isolated local PostgreSQL 17.12 cluster.

## Execution environment

- Used the installed PostgreSQL 17.12 binaries at `D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin`.
- Created a unique temporary cluster and database, bound only to an available `127.0.0.1` port. The validation runner stopped and removed that temporary cluster after execution.
- Created local `anon`, `authenticated`, and `service_role` role shims, then applied `supabase/migrations/023_agmarknet_market_price_observations.sql` with `psql` against real PostgreSQL.
- No hosted Supabase connection or write was used. Migrations 001 through 022 and the pre-existing blockchain validation database were not touched.

## SQL execution results

- Migration 023 executed successfully and created all three expected tables: `agricultural_market_price_observations`, `market_price_sync_runs`, and `market_price_sync_lease`.
- **45 SQL assertions passed**, covering table creation, RLS enablement and policy, effective table/function grants, lease lifecycle, run lifecycle, ingestion and recovery behavior.
- **8 prohibited role operations were rejected by PostgreSQL:** unauthorized lease acquisition for `anon` and `authenticated`, unauthorized ingestion for `anon`, unauthorized finalization for `authenticated`, direct run `INSERT` and `UPDATE` for `service_role`, and observation reads for `anon` and `service_role`. Authorized service-role lease RPC calls succeeded; authenticated observation reads allowed by policy succeeded.
- **Separate-connection concurrency:** two independent `psql` connections raced for an empty lease slot. Exactly one acquisition returned true and the other returned false.
- Lease owner renewal succeeded and extended expiry; wrong-owner and expired-owner operations were rejected. An expired lease was recovered by a new owner, with the interrupted running run marked failed. Release failed unfinished work and removed the lease.
- Expired/stale workers could not create a running row, ingest observations, or finalize a run. Wrong owners could not create or finalize runs.
- Ingestion inserted two observations; a repeated batch inserted zero, updated zero, and reported two unchanged. A price correction updated one row and reported one unchanged while preserving the corrected observation row identity.
- Invalid price bounds and an unverified unit falsely labeled as `INR/kg` were rejected. The invalid multi-row batch left no partial observation writes.
- Succeeded, partial, and failed run finalization passed; status, completion time, summary, and error behavior were checked. Observation rows retained `price_unit = 'unverified'`.

## Targeted corrections

Real SQL execution and the parallel lock-order review confirmed these controls are needed in migration 023:

1. `release_market_price_sync_lease` now locks and validates the lease before updating runs, matching acquisition and finalization lock order and avoiding the prior inverse-order deadlock risk.
2. Direct `service_role` `INSERT`/`UPDATE` privileges on synchronization runs were removed. Run creation is performed through the new owner- and active-lease-checked `create_market_price_sync_run` RPC.
3. The synchronization worker now creates runs through that RPC, preventing stale workers from leaving orphan `running` records.

No applied migration was edited, and no hosted data, historical order, or blockchain record was modified.

## Application checks

- Focused regression suite: **18 passed, 0 failed** (`scripts/agmarknet.test.mjs`).
- CLI subprocess smoke tests: **3 passed, 0 failed** (`scripts/market-price-cli.test.mjs`) under Node.js 24.15.0 and the existing `--conditions=react-server --import tsx` setup. Mocked AGMARKNET responses verified successful CLI startup, `.env.local` loading, process-environment precedence, dry-run operation with invalid Supabase settings without any Supabase request, and exit codes 2 for an unsupported commodity and 1 for a failed sync. The mock rejects all non-AGMARKNET requests; secret-like test values were not printed.
- TypeScript: **passed** (`npx tsc --noEmit`).
- Targeted ESLint: **passed** for both CLI entry points, CLI subprocess tests, and the related sync/regression modules.

## CLI runtime compatibility correction

- Moved the asynchronous work in `scripts/sync-agmarknet.ts` into `main()` with a catch handler that reports a generic safe error and sets exit code 1. Unsupported commodities retain exit code 2; unsuccessful synchronization returns exit code 1.
- Wrapped `scripts/check-agmarknet-target.ts` in `main()` and the same nonzero-error handling. Neither entry point uses top-level await.
- Both entry points call Next's `loadEnvConfig(process.cwd())` inside `main()`. The subprocess checks loaded test-only `.env.local` values without displaying them and verified that environment variables already supplied by GitHub Actions/process environment take precedence.
- The project module type, TypeScript module settings, Node version, and package scripts were left unchanged.

## Limitations

This validates migration 023 and PostgreSQL behavior on a fresh local PostgreSQL 17.12 cluster with Supabase role shims. It does not validate hosted Supabase platform configuration, production data, network policies, or deployment behavior. No hosted migration was deployed.
