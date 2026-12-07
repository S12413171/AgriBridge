# ML-11C Automated Government Market Price Synchronization

## Implementation summary

Added an explicit, owner-gated GitHub Actions workflow for the existing AGMARKNET command and a read-only readiness diagnostic in the existing Python forecasting service. No hosted synchronization was activated, no database migration or write was performed, and no market data, model artifacts, or model selection was changed.

The workflow remains disabled unless repository variables explicitly enable both synchronization and hosted writes. Manual runs require a separate confirmation input. The existing project-reference validation, service-role-only ingestion RPCs, database lease, bounded API retries, four-hour execution deadline, and per-commodity partial-failure summaries remain in force.

The readiness endpoint uses the forecasting service's existing identity normalization, freshness policy, recent-reporting-day threshold, current forecast path, and unverified-unit safeguard. It is read-only and cannot enable current XGBoost inference. Persistence remains the validation-selected current method.

## Files created or modified

- `.github/workflows/agmarknet-sync.yml` — added an explicit hosted-write confirmation input for manual runs and kept independent activation gates for scheduled runs.
- `python-services/price-forecast/main.py` — added a protected `POST /readiness` endpoint, a bounded request model/body size, and a 30-second execution limit.
- `python-services/price-forecast/readiness.py` — new reporting-date, coverage, lag/window, identity, unit, readiness, and reason diagnostics.
- `python-services/price-forecast/tests/test_forecasting.py` — added readiness tests for repeated dates, coverage windows, exact lags, unit/history blockers, and unmatched identities.
- `python-services/price-forecast/README.md` — documented the protected, read-only readiness API.
- `scripts/agmarknet.test.mjs` — added workflow authorization/configuration checks and repeat-date/new-date observation accumulation checks.
- `ML_11C_AUTOMATED_MARKET_SYNC_REPORT.md` — this report.

## Workflow configuration and security

- Schedule: `0 */4 * * *` (once every four hours, UTC).
- Manual trigger: `workflow_dispatch`, requiring `confirm_hosted_writes=true`.
- Scheduled and manual runs both require repository variables `AGMARKNET_SYNC_ENABLED=true`, `AGMARKNET_ALLOW_HOSTED_WRITES=true`, a configured expected project reference, and a valid target URL. A manual run additionally requires the confirmation input.
- Hosted synchronization is disabled by default: absent/false variables do not run the job. No activation was performed.
- The target-validation command runs before synchronization and checks the HTTPS Supabase project reference against `SUPABASE_EXPECTED_PROJECT_REF`.
- Permissions are limited to `contents: read`. The job has a 270-minute timeout; the existing synchronizer stops at its four-hour deadline.
- GitHub concurrency uses one shared group with `cancel-in-progress: false`; the existing database lease remains the cross-run/write guard and recovers expired or unfinished runs.
- API and service-role credentials are passed only as GitHub Actions secrets to the sync step. No credential values are recorded in this report or emitted by the tests.
- No extra services or dependencies were added.

## Historical accumulation behavior

The existing observation schema and synchronizer already implement the requested accumulation safeguards; they were retained:

- The government `arrival_date` is parsed into `reporting_date`; the original date string, complete source payload, and source identity fields are retained.
- `ingested_at` and `last_synchronized_at` remain separate synchronization timestamps.
- The stable source identity includes the source, original source market identity, commodity/variety/grade, and reporting date, but not prices. Exact repeats therefore hit the same unique key; valid source corrections update that row.
- A distinct reporting date has a distinct identity and inserts a separate observation. Existing rows for previous dates are not deleted.
- Conflicting duplicates in one response are rejected rather than selecting a winner. Empty responses do not delete data. Partial upstream pages are reported as partial and valid received observations can still be ingested.
- `price_unit='unverified'` and existing unit verification safeguards are unchanged; no conversion or fabricated date/observation was introduced.

The regression tests exercise insert-once/repeat synchronization, price correction, a subsequent reporting date, empty data, partial failures, and lease rejection/recovery using mocked stores. No hosted database writes were made.

## Readiness diagnostic and current findings

The new protected `POST /readiness` endpoint takes bounded current-feed observations supplied by a trusted server-side caller. It does not read or write Supabase itself. A caller should obtain rows through the existing read-only market-price API and must not expose the Python service token to a browser.

For each historical market series and each current-feed-only identity, the response includes actual available current-feed reporting dates, latest reporting date/age, 7/14/30-calendar-day observation coverage, exact-calendar lags (1/3/7/14/30), rolling-window counts, exact historical identity compatibility, source-unit status, experimental-ML readiness, and blocker reasons. Repeated reporting dates count once; missing dates are not filled. Readiness is evaluated through the existing forecasting path and uses its current policy, including freshness, distinct reporting days, market identity, and unit safeguards.

No live database/API refresh was performed for this report. The latest evidence remains the ML-11A baseline: 45 exact current-to-historical market matches with one reporting date each, 200 historical series without a current-feed match, and unverified source units. Thus the matched series remain below the existing experimental recent-history threshold and also fail unit compatibility; unmatched series remain unavailable. New diagnostic regression fixtures confirm `insufficient_recent_reporting_days`, report unverified units, and preserve unmatched identities and dates separately.

The response explicitly reports Persistence as the selected current method and XGBoost artifacts as experimental candidates not selected for current inference. No elapsed-time threshold or readiness result changes model selection or enables inference.

## Tests and actual results

- Market-price suite including CLI and reliability tests: **37 passed, 0 failed**.
- Python forecasting/readiness suite: **15 passed, 0 failed** (using the existing `D:\AgriBridge-ML` read-only research artifacts).
- Protected FastAPI readiness smoke test with isolated in-memory data: **passed**; unauthenticated request returned 401, authorized request returned a structured `insufficient_history` result and confirmed current experimental ML stayed disabled.
- Workflow YAML parsed locally; scheduled sync job was present.
- Targeted ESLint on market sync test files: **passed**.
- `npx tsc --noEmit`: **passed**.
- `npm run build`: **passed**; production build completed and generated application routes successfully.
- Python `py_compile` for the diagnostic, service route, and tests: **passed**.
- No hosted database reads/writes, migrations, live AGMARKNET request, scheduled workflow run, or workflow activation was performed.

## Owner-side activation and verification

### Configure GitHub Actions

In the repository, open **Settings → Secrets and variables → Actions**.

Create these repository **secrets** (names only):

- `AGMARKNET_API_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Create these repository **variables**:

- `NEXT_PUBLIC_SUPABASE_URL` — the approved HTTPS Supabase project URL.
- `SUPABASE_EXPECTED_PROJECT_REF` — the exact project reference for that URL.
- `AGMARKNET_ALLOW_HOSTED_WRITES` — set to `false` until owner approval.
- `AGMARKNET_SYNC_ENABLED` — set to `false` until owner approval.

Before activation, the owner must review and apply the existing migration `supabase/migrations/023_agmarknet_market_price_observations.sql` to the approved project through the normal approved deployment process. This implementation did not apply it.

### Activate scheduled synchronization

After confirming the target project, migration, credentials, and provider/API access, set both `AGMARKNET_ALLOW_HOSTED_WRITES` and `AGMARKNET_SYNC_ENABLED` to `true`. These are explicit owner-controlled switches; scheduled hosted synchronization is not active until then. The workflow runs at four-hour intervals.

### Run manually

Open **Actions → AGMARKNET market price synchronization → Run workflow**, select the branch containing the workflow, and set `confirm_hosted_writes` to `true`. The owner must also have explicitly enabled both repository variables above; the manual input cannot bypass either variable, target validation, or the database lease.

Inspect the completed run and per-commodity JSON summaries in the Actions logs. Successful runs report fetched/accepted/inserted/updated/unchanged/duplicate/rejected counts; partial or failed runs have a nonzero command exit status and bounded error summaries.

### Check accumulated reporting dates

After an approved run, use the Supabase SQL editor or another authorized read-only connection to inspect observations:

```sql
SELECT commodity, reporting_date, COUNT(*) AS observations
FROM public.agricultural_market_price_observations
GROUP BY commodity, reporting_date
ORDER BY reporting_date DESC, commodity;
```

Inspect recent run status without exposing secrets:

```sql
SELECT commodity, status, started_at, completed_at, summary, error_summary
FROM public.market_price_sync_runs
ORDER BY started_at DESC
LIMIT 30;
```

### Disable synchronization

Set either `AGMARKNET_SYNC_ENABLED` or `AGMARKNET_ALLOW_HOSTED_WRITES` to `false` (or remove the variable) to prevent subsequent scheduled/manual hosted writes. An already-running job is not force-cancelled; its bounded runtime, workflow concurrency, project validation, and database lease continue to apply.

## Remaining blockers

- The workflow is intentionally inactive until the owner configures secrets/variables, approves hosted writes, and confirms migration 023 is applied to the intended project.
- Historical date-range acquisition, retention/reuse rights, price-unit verification, and exact market/variety compatibility remain unresolved as documented by ML-11A. This workflow accumulates only actual observations returned by the existing current feed; it is not a historical backfill and does not guarantee that the upstream source will report every date.
- The readiness endpoint is diagnostic only and needs a trusted caller to supply current observations. No new UI, browser token exposure, or automatic forecasting integration was added.
- Current XGBoost inference remains blocked by the existing freshness, data-quality, feature, market identity, unit compatibility, and model-validation safeguards. Persistence remains the default.
