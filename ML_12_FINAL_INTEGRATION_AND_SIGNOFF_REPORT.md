# ML-12 Final Integration and Sign-off Report

**Verification date:** 2026-12-07
**Application workspace:** `D:\AgriBridge\AgriBridge`
**ML research workspace:** `D:\AgriBridge-ML`

## 1. Executive sign-off

**Final status: NEEDS SIGN-OFF / PARTIAL COMPLETION**

The complete market-intelligence implementation is preserved, and the implementation, regression suites, local forecasting runtime, public market-price read path, model integrity, and build outputs were verified. The module cannot receive a full sign-off because independent recent government-history coverage, unit verification, redistribution authorization, live browser interaction, and owner activation of hosted synchronization remain unresolved.

No migrations were applied, no hosted database write was executed, no GitHub Actions synchronization was activated, no model was retrained or replaced, and no commit or push was made. Existing uncommitted workspace changes were preserved.

## 2. Complete implementation summary

### Government market data

- Existing public read RPC and narrow anonymous market-price API are retained.
- Commodity normalization and district/market identity preservation are implemented.
- Reporting dates and synchronization timestamps are separate fields.
- Repeated source identities prevent exact duplicate rows; new reporting dates add observations.
- Public cache behavior, transient retry handling, stale fallback, unavailable states, and stale indicators are implemented.
- Hosted synchronization is implemented but disabled by owner-controlled repository variables.

### Forecasting

- Standalone authenticated FastAPI service is implemented on port 8004.
- Public health information and protected capabilities, forecast, replay, historical-series, historical-observations, and readiness endpoints are implemented.
- Persistence is the operational default for current forecasts.
- XGBoost 1-day and 3-day and regularized XGBoost 7-day artifacts remain experimental candidates.
- Exact-calendar feature generation, missing-date handling, unsupported-identity rejection, historical replay, stale-data handling, insufficient-history handling, and unverified-unit handling are implemented.
- Restricted historical parquet access is not exposed publicly without explicit `HISTORICAL_RESEARCH_PUBLIC_ACCESS=true`.

### Market Insights

- Public, farmer, buyer, and shared navigation surfaces link to the existing Market Insights implementation.
- Government observation cards, charts, commodity/district/market controls, forecast controls, historical replay controls, multilingual labels, and theme controls are preserved.
- Restricted historical research access is blocked unless a separate public-access flag is enabled.

### Localization

- English, Hindi, and Marathi key parity is implemented.
- Static-text runtime bridge and `app_language` persistence are implemented.
- User-generated values and canonical database/API values remain outside the translation dictionary.

## 3. Government market-data verification

Read-only/dry-run verification found:

- Public `/api/market-prices` returned HTTP 200 for distinct uncached commodity keys.
- Warm repeat requests were HTTP 200 with cache status `hit`.
- Actual uncached/warm latency samples:
  - Tomato: 1799 ms miss, 67 ms warm.
  - Onion: 211 ms miss, 42 ms warm.
  - Potato: 156 ms miss, 35 ms warm.
- An uncached history request for Tomato with limit 5 returned HTTP 200; the repeated request was a warm hit.
- Public historical research route returned HTTP 403 while `HISTORICAL_RESEARCH_PUBLIC_ACCESS` was not enabled.
- No live AGMARKNET outage was reproduced. The live-provider cause of an earlier owner-reported 503 remains unconfirmed.
- Retry, timeout, stale fallback, cache, coalescing, duplicate, partial-failure, lease, and empty-response behavior was verified by deterministic tests, not by an induced hosted outage.
- Docker is unavailable in this environment, but no Docker-based database tier is required for the existing deterministic tests.

## 4. Forecasting runtime verification

The real FastAPI process started successfully on `127.0.0.1:8004` using the declared research dependencies and existing model artifacts.

| Check | Actual result |
|---|---|
| `/health` | HTTP process ready; status `ready` |
| `/capabilities` | Unauthorized: 401; authorized: Tomato, Onion, Potato |
| `/forecast` unauthorized | Protected authentication required; rejected |
| `/replay-options` | Actual replay dates returned; 180 bounded dates for the tested identity |
| `/historical-series` | 70 Tomato historical series returned |
| `/historical-observations` | 3 bounded observations returned for Nagpur/Ramtek Potato test |
| `/readiness` | Unauthorized: 401; authorized: structured 245-series report |

Actual persistence inference was exercised for every supported commodity and every supported horizon:

| Commodity | 1-day origin/target | 3-day origin/target | 7-day origin/target |
|---|---|---|---|
| Tomato | 2026-12-06 / 2026-12-07 | 2026-12-06 / 2026-12-09 | 2026-12-06 / 2026-12-13 |
| Onion | 2026-12-06 / 2026-12-07 | 2026-12-06 / 2026-12-09 | 2026-12-06 / 2026-12-13 |
| Potato | 2026-12-06 / 2026-12-07 | 2026-12-06 / 2026-12-09 | 2026-12-12 / 2026-12-13 |

The test persistence value was a direct current observation carry-forward of 110.0. It was not a learned trend.

Historical experimental replay was actually invoked. A late replay origin of 2026-04-14 returned a target of 2026-04-15 with status `available`, historical replay labeling, and experimental candidate selection. Pre-validation-period replay remains rejected by the service.

Current experimental XGBoost remained unavailable. The actual readiness report returned 245 historical series and independent unit/history blockers; no current experimental prediction was fabricated.

## 5. Model artifact and evaluation verification

All three deployed XGBoost-family artifacts passed manifest SHA256 checks and 26-feature schema checks.

| Horizon | Validation-selected model | Validation MAE | Validation RMSE | Validation MAPE | Validation R2 |
|---|---|---:|---:|---:|---:|
| 1 day | Persistence | 208.616495 | 502.077839 | 10.052582% | 0.785068 |
| 3 day | Persistence | 282.771210 | 661.574530 | 13.299328% | 0.652442 |
| 7 day | Persistence | 363.215237 | 709.747005 | 17.582130% | 0.589195 |

| Horizon | Experimental artifact | Retrospective test records | Test MAE | Test RMSE | Test MAPE | Test R2 |
|---|---|---:|---:|---:|---:|---:|
| 1 day | XGBoost | 19027 | 143.515111 | 323.305570 | 10.218935% | 0.763027 |
| 3 day | XGBoost | 18504 | 180.036668 | 347.049795 | 12.926995% | 0.713079 |
| 7 day | XGBoost Regularized | 22449 | 218.653874 | 430.912953 | 15.556202% | 0.574249 |

These values come from the saved manifest and saved retrospective prediction files. R2 is reported only as R2. MAPE is not presented as a classification accuracy percentage, and 100 minus MAPE is not presented as accuracy.

The validation split selected Persistence for every horizon. Experimental XGBoost is not the production-selected model. Historical replay predictions are retrospective and are not operational current forecasts.

### Dataset limitations

The existing V2 research parquet contains 182,017 rows across 245 series, from 2020-01-01 through 2026-04-20. It does not cover the current December 2026 30/60/90-day windows. Source units are unverified. No independent recent validation dataset was available.

The ML-11A investigation found 45 exact current-feed identity matches and 200 unmatched historical series. One reporting date was available for each matched identity, below the 21-day experimental threshold. Current XGBoost therefore remained blocked.

## 6. Market Insights browser verification

### Verified

- The public `/market-insights` route loaded and the initial browser snapshot showed no sign-in requirement.
- Government data controls and public loading state were present.
- English, Hindi, and Marathi language options were present in the top navigation.
- Light/dark theme control was present.
- The Market Insights tab structure and public/portal navigation links were present.

### Not independently completed

- The integrated browser CDP endpoint timed out/reconnected unsuccessfully.
- A local Playwright Chromium installation was attempted. Browser scripts could navigate HTTP 200 routes in server logs but failed to obtain the `body` DOM within 30 seconds, so interactive language switching, theme application, commodity selections, charts, mobile layouts, and authenticated portal flows could not be claimed as visually verified.
- Farmer and buyer access could not be independently exercised in this turn because no verified demo login session was established.
- Government card/chart data, historical replay controls, exact-calendar chart spacing, adaptive axes, forecast labels, retry/unavailable states, responsive layouts, and all themes are therefore classified **Not independently verified** rather than complete.

## 7. Localization runtime verification

### Static/parity verification

- 1198/1198 English, Hindi, and Marathi dictionary keys passed.
- Marathi English-copy detection: 0 copies.
- The audit reported 0 hardcoded JSX text candidates in the scanned source list.
- Existing `app_language` persistence and document-language synchronization implementation was inspected.
- No confirmed hydration, reconciliation, repeated-loop, dynamic-rendering, form-control, or mutation defect was found.

### Runtime limitations

Browser-level hydration/console and language-switch persistence checks were not completed because the browser control endpoint was unavailable and the fallback Playwright DOM wait timed out. No localization code was changed.

## 8. Automatic synchronization verification

The workflow and implementation were inspected from `.github/workflows/agmarknet-sync.yml`, `scripts/sync-agmarknet.ts`, `scripts/check-agmarknet-target.ts`, migrations, and tests.

Verified:

- Schedule: `0 */4 * * *`.
- Manual workflow requires `confirm_hosted_writes=true`.
- Both `AGMARKNET_SYNC_ENABLED=true` and `AGMARKNET_ALLOW_HOSTED_WRITES=true` are required.
- `SUPABASE_EXPECTED_PROJECT_REF` must be non-empty.
- Target validation compares the approved HTTPS project URL against the expected project reference.
- Hosted write authorization is separately required.
- Workflow permissions are limited to `contents: read`.
- Job timeout is 270 minutes; synchronization also retains a four-hour execution deadline.
- Concurrency uses shared key `agmarknet-market-price-sync` with `cancel-in-progress: false`.
- Database lease rejects concurrent owners and permits bounded expiry recovery.
- Hosted synchronization is disabled by default.
- No hosted write or workflow activation was performed.

Secrets and variables required by the implemented workflow:

| Type | Name |
|---|---|
| Repository secret | `AGMARKNET_API_KEY` |
| Repository secret | `SUPABASE_SERVICE_ROLE_KEY` |
| Repository variable | `NEXT_PUBLIC_SUPABASE_URL` |
| Repository variable | `SUPABASE_EXPECTED_PROJECT_REF` |
| Repository variable | `AGMARKNET_ALLOW_HOSTED_WRITES` |
| Repository variable | `AGMARKNET_SYNC_ENABLED` |

Owner activation instructions are in section 12.

## 9. Test counts and results

| Suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Market-price and AGMARKNET regressions | 33 | 0 | 0 |
| Python forecasting/readiness unittest suite | 15 | 0 | 0 |
| Market Insights integration tests | 13 | 0 | 0 |
| Localization parity audit | 3 | 0 | 0 |
| TypeScript `npx tsc --noEmit` | Passed | 0 | 0 |
| Relevant ESLint checks | Passed | 0 | 0 |
| Production build | Passed | 0 | 0 |
| Git diff whitespace check | Passed | 0 | 0 |

Market Insights integration tests are source-level integration tests, not a substitute for browser rendering verification.

The bounded runtime API probe was also executed:

- 5 uncached public market-price keys returned HTTP 200; 5 matching repeats were warm-cache hits.
- Public restricted historical route returned HTTP 403.
- Forecast service protected endpoints returned 401 without auth and 200-style/structured responses with auth.

## 10. Files modified in ML-12

This ML-12 verification added only:

- `ML_12_FINAL_INTEGRATION_AND_SIGNOFF_REPORT.md`

No application source or existing report was modified as part of ML-12. Temporary dependency environments were used for verification and not recorded as source changes.

## 11. Known limitations and external blockers

1. Historical government date-range access is not lawfully or technically verified.
2. AGMARKNET 2.0 historical route testing returned HTTP 403.
3. e-NAM public POST requests tested in the historical investigation returned HTTP 500 with empty bodies.
4. No official source provides verified, retained, unit-compatible, market-compatible current research history in the available evidence.
5. Price-unit and aggregation compatibility remain unverified.
6. Public redistribution/reuse authorization remains unresolved.
7. Independent recent validation coverage is unavailable.
8. Actual browser interactions and responsive visual verification remain incomplete.
9. Docker is unavailable, while Node.js and Playwright availability were independently checked.
10. The original intermittent upstream 503 was not reproduced.

## 12. Deployment prerequisites

Before owner activation:

1. Apply migration 023 through the normal approved deployment process.
2. Confirm migration 024/public read RPC is already deployed if public market prices are to remain public.
3. Configure `NEXT_PUBLIC_SUPABASE_URL` with the exact approved HTTPS Supabase project.
4. Configure `SUPABASE_EXPECTED_PROJECT_REF` exactly.
5. Configure `AGMARKNET_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` as repository secrets.
6. Provision and start the FastAPI service with a 32-character-or-longer bearer token.
7. Set `PRICE_FORECAST_SERVICE_URL` and `PRICE_FORECAST_SERVICE_TOKEN` for the Next.js server process only.
8. Do not expose the service token to browser code.
9. Keep `HISTORICAL_RESEARCH_PUBLIC_ACCESS` unset/false until redistribution authorization is obtained.
10. Keep hosted synchronization variables false until owner approval.

## 13. Exact owner-side commands

### Start the Next.js application

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
npm install
npm run dev
```

### Start the FastAPI forecasting service

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
$env:PRICE_FORECAST_HISTORICAL_PATH = 'D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet'
$env:PRICE_FORECAST_MODEL_DIR = 'D:\AgriBridge\AgriBridge\models\price-forecast'
$env:PRICE_FORECAST_SERVICE_TOKEN = '<approved-secret-from-server-environment>'
& 'D:\AgriBridge-ML\.venv\Scripts\python.exe' -m uvicorn main:app --app-dir 'D:\AgriBridge\AgriBridge\python-services\price-forecast' --host 127.0.0.1 --port 8004
```

### Run final regression suites

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
npm run test:market-prices
npm run test:i18n
node --conditions=react-server --import tsx --test scripts/ml10b-market-insights.test.mjs scripts/ml10c-public-access.test.mjs
npx tsc --noEmit
npx eslint src/components/marketplace/market-insights.tsx src/components/marketplace/market-price-intelligence.tsx src/contexts/LanguageContext.tsx src/app/api/market-prices/route.ts src/app/api/market-prices/historical/route.ts scripts/agmarknet.test.mjs scripts/market-price-reliability.test.mjs scripts/i18n-localization-audit.test.mjs
npm run build
git --no-pager diff --check
```

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
$env:PRICE_FORECAST_TEST_ML_ROOT = 'D:\AgriBridge-ML'
& 'D:\AgriBridge-ML\.venv\Scripts\python.exe' -m unittest discover -s 'python-services\price-forecast\tests' -p 'test_forecasting.py' -v
```

## 14. GitHub Actions activation instructions

In GitHub repository settings, open **Settings → Secrets and variables → Actions**.

Create:

- Secret: `AGMARKNET_API_KEY`
- Secret: `SUPABASE_SERVICE_ROLE_KEY`
- Variable: `NEXT_PUBLIC_SUPABASE_URL`
- Variable: `SUPABASE_EXPECTED_PROJECT_REF`
- Variable: `AGMARKNET_ALLOW_HOSTED_WRITES=false`
- Variable: `AGMARKNET_SYNC_ENABLED=false`

Before activation, apply migration 023 to the approved Supabase project through the normal owner-reviewed deployment process.

After final approval:

1. Set `AGMARKNET_ALLOW_HOSTED_WRITES=true`.
2. Set `AGMARKNET_SYNC_ENABLED=true`.
3. Open **Actions → AGMARKNET market price synchronization**.
4. For a manual run, choose **Run workflow**, set `confirm_hosted_writes=true`, and select the intended branch.
5. Confirm that scheduled execution remains four-hourly.
6. Review logs and the existing synchronization run tables without sharing secret values.

To disable synchronization immediately, set either activation variable to `false` or remove it. An already-running workflow may finish within its existing lease and timeout safeguards.

## 15. Final classification

| Functionality | Classification |
|---|---|
| Public market-price read RPC and bounded API | Implemented and runtime verified |
| Public cache, stale fallback, and retry tests | Implemented and automatically tested |
| Persistence 1/3/7-day current forecasts | Implemented and runtime verified |
| Historical replay for supported commodities | Implemented and runtime verified |
| 15 Python forecasting/readiness tests | Implemented and automatically tested |
| Model artifact integrity and manifest metrics | Implemented and runtime verified |
| Localization key parity | Implemented and automatically tested |
| Localization browser loop/hydration verification | Not independently verified |
| Government cards and chart browser interactions | Not independently verified |
| Farmer/buyer browser access | Not independently verified |
| Historical restricted public data | Implemented and activation pending / external authorization required |
| XGBoost current operational forecasting | Implemented but activation pending; blocked by external data |
| AGMARKNET hosted synchronization | Implemented but activation pending |
| Historical government data acquisition/backfill | Blocked by external data |
| Independent recent validation | Blocked by external data |

## 16. Module sign-off

**Sign-off result:** Conditional implementation pass, final owner/data sign-off required.

The runtime implementation and regression evidence are sufficient to freeze the codebase only from a software-regression perspective. The module must not be described as fully end-to-end verified until recent authorized history, unit compatibility, browser rendering, and owner activation evidence are available.
