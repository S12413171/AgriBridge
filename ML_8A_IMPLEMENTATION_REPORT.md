# ML-8A Implementation Report

## Delivered

This is an additive implementation. It does not change marketplace UI, product prices, inventory, orders, blockchain records, ML predictions, or the separate research workspace. It does not import the historical dataset or make hosted changes.

### Files created or modified

- `src/lib/market-prices/agmarknet.ts` — server-only API client, supported commodity configuration, validation, retries, bounded pagination, date/price validation, and normalization.
- `src/lib/market-prices/sync.ts` — reusable per-commodity synchronization with idempotent upserts and result accounting.
- `src/app/api/market-prices/route.ts` — authenticated read-only API with district, market, commodity, date, and limit filters.
- `scripts/sync-agmarknet.ts` — manual CLI with dry-run and optional single commodity.
- `scripts/agmarknet.test.mjs` — focused normalization/client/service/API guard tests.
- `supabase/migrations/023_agmarknet_market_price_observations.sql` — additive observations and sync-run tables, indexes, grants, RLS, and sync timestamp trigger.
- `.github/workflows/agmarknet-sync.yml` — four-hour scheduled workflow gated off by default.
- `.env.example`, `package.json` — safe AGMARKNET configuration names and commands.

## Data and schema decisions

Observations retain source attribution, original names, the full source JSON payload, canonical district/commodity, normalized market key, source market spelling, variety/grade, reporting date, min/max/modal prices, unit status, ingestion time, and last synchronization time. `source_identity` is unique and derived from exact source state, district, market, commodity, variety, grade, and reporting date. This lets later source corrections update the same observation, while distinct market branches remain separate. Repeated identical records within a response are counted and collapsed.

The migration grants authenticated users read access through RLS and restricts observation/run writes to the server-side `service_role`. No service key is used by browser code. The sync process never deletes observations, including after empty or failed API responses.

## API contracts

`GET /api/market-prices` requires an authenticated AgriBridge user. Optional query parameters are `district`, `market`, `commodity`, `from`, `to`, and `limit` (1–500; default 100). It returns `source`, `today_ist`, count, and observations containing source attribution, original market/district/commodity, actual reporting date, prices and unit status, ingestion/synchronization timestamps, `reported_today`, `age_days`, and freshness (`reported_today`, `recent_report`, `stale_report`, or `future_report`). It is private and no-store cached.

CLI: `npm run market-prices:sync -- --dry-run` fetches and validates all supported commodities without connecting to Supabase. Add `-- --dry-run --commodity=Tomato` for one commodity. Removing `--dry-run` performs database writes and should only be used after migration and hosted configuration approval.

The client uses the server-only `AGMARKNET_API_KEY`; it is sent only to `api.data.gov.in` and is never included in logs or returned by the application API. Requests time out after 15 seconds, retry transient errors up to three attempts with bounded backoff, request at most 20 pages of 500 records per commodity, and validate response shapes and every observation before ingestion.

## Normalization

The rules follow `D:\AgriBridge-ML\scripts\03_clean_historical_data.py`: trim/collapse whitespace; case-insensitive known district and commodity aliases; conservative market key normalization that strips only leading/trailing APMC labels and normalizes parenthesis spacing. It does not merge branch names or use fuzzy matching. Original source values and payload remain stored. Only Maharashtra and the ten verified commodities are accepted.

## Price unit verification

No INR/kg conversion is enabled. The resource response fields used here contain no price-unit field. The official [AGMARKNET data-entry manual](https://agmarknet.gov.in/DailyDataEntry/UserManual.pdf) describes prices in standard Rs/quintal while also allowing variety-specific price-unit preferences, including Rs/Number; the official [resource catalog](https://data.gov.in/catalog/current-daily-price-various-commodities-various-markets-mandi) describes minimum, maximum, and modal daily wholesale prices but does not specify a unit per returned row. Since the API response does not carry that variety-level unit metadata, this implementation stores `price_unit = 'unverified'` and preserves source numeric values without conversion.

## Security and operations

- Sync and read modules run server-side; public environment-variable prefixes are not used for the AGMARKNET key or service-role key.
- The read endpoint requires a trusted authenticated identity and is read-only.
- New tables have RLS enabled. Anonymous writes and reads are denied; authenticated users can select observations only; `service_role` can write through server-side code.
- API error messages omit request URLs, keys, and raw response bodies.
- Empty responses are treated as a valid zero-record result. Failed commodities are reported individually and do not prevent other commodities from being attempted.
- Workflow concurrency uses a shared group and does not cancel a running job. The workflow job runs only when repository variable `AGMARKNET_SYNC_ENABLED` equals `true`.

## Tests and local validation

Focused tests cover whitespace/aliases, conservative market identities, original-value preservation, date parsing, invalid price ranges, duplicate accounting, bounded pagination and transient retry, empty responses/API outage, freshness, and authenticated/bounded API guard structure.

Results in this workspace:

- `npx tsc --noEmit` — passed.
- Targeted ESLint on the new TypeScript files — passed.
- Focused tests — 7 passed. The normal `tsx` startup in this Windows environment failed in `os.userInfo()` (`uv_os_get_passwd returned ENOMEM`), so the same suite was run successfully with a one-off Node preload that stubs that environment-only call:

  ```powershell
  node --import "data:text/javascript,import os from 'node:os'; os.userInfo = () => ({ username: 'codex' })" --conditions=react-server --import tsx --test scripts/agmarknet.test.mjs
  ```

- Production build — not completed. The default build directory was locked by an existing Node process (`EPERM` on `.next/app-path-routes-manifest.json`). An isolated build directory avoided that lock, but Next.js could not fetch the app's existing Google Fonts due to unavailable network access. No existing process was terminated and no existing UI/font configuration was changed.
- No live AGMARKNET request, hosted database read/write, migration, or scheduled workflow run was performed.

## Hosted deployment steps (not executed)

1. Review migration 023 and apply it to the intended hosted Supabase project only after owner approval:

   ```powershell
   npx supabase link --project-ref <approved-project-ref>
   npx supabase db push
   ```

2. Configure server secrets in the deployment environment: `AGMARKNET_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. Configure `NEXT_PUBLIC_SUPABASE_ANON_KEY` for the application as usual. Never use a `NEXT_PUBLIC_` prefix for either secret.
3. Run a CLI dry-run in an appropriately configured trusted environment:

   ```powershell
   npm run market-prices:sync -- --dry-run
   ```

4. For GitHub Actions, add repository secret `AGMARKNET_API_KEY`, repository secret `SUPABASE_SERVICE_ROLE_KEY`, and repository variable `NEXT_PUBLIC_SUPABASE_URL`. Keep repository variable `AGMARKNET_SYNC_ENABLED=false` until the owner explicitly approves activation and validates the hosted migration/configuration. Set it to `true` to enable the four-hour schedule; `workflow_dispatch` is gated by the same variable.

## Remaining limitations

- Price units cannot be verified per record from this resource response; consumers must display source values as unverified and must not imply INR/kg.
- The API is a current daily price resource and may return delayed reporting dates. Freshness is derived from the actual `arrival_date`, not synchronization time.
- Upsert inserts vs updates are counted using a preflight identity lookup; concurrent external writers could make the split approximate, while total accepted/upserted records remains reliable.
- Hosted migration, permissions, live API behavior, and scheduled execution still require deployment-owner verification.
