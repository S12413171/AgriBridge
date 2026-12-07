# ML-10 Market Insights Integration Report

## Scope and inspected implementation

Reviewed the existing market-price read route, AGMARKNET normalization and freshness modules, migration 023, authenticated Supabase server client, Market Insights panel, demand-forecast route/component/service, ML-9 report, and price-forecast FastAPI request/response code and README. Read the installed Next.js 16.3.5 Route Handler guide before changing Next.js routes.

The project already contained ML-8B/ML-9 implementation files and reports as uncommitted workspace content. Those existing changes were preserved. No hosted database operation or migration was run.

## Implementation

- Replaced the static fabricated price cards and SVG trend with stored AGMARKNET observations in the existing Market Insights price tab.
- Added commodity, district, and market selectors. Actual stored commodities are combined with the known AGMARKNET supported list so unobserved commodities remain selectable and are explicitly marked. Capsicum is not mapped to Chilly Capsicum.
- Displays latest stored minimum, maximum and modal prices, reporting date, variety/grade when present, source, last synchronization timestamp, and stored-history availability. Adds same-date market comparison; markets without a same-date row are identified as lacking a comparable report.
- Adds a bounded historical read (180 rows) from the authenticated market-price table. The chart groups variety/grade rows by reporting date using their median modal value and plots dated points without connecting or filling missing dates. It does not query or transfer the research parquet to the browser.
- Adds authenticated `/api/market-prices/forecast` POST integration. It validates strict request fields, requires an application identity, reads up to 500 observations from Supabase with that session, and constructs the FastAPI current request exclusively from database values. Browser observation payloads are rejected as extra fields.
- Adds an authenticated GET for `/api/market-prices/forecast` to retrieve up to 180 valid replay dates from the forecasting service. The service endpoint returns dates and series identity only, not historical prices.
- Uses server-only `PRICE_FORECAST_SERVICE_URL` and `PRICE_FORECAST_SERVICE_TOKEN`. Forecast calls have a 12-second timeout; replay option calls have a 5-second timeout. Upstream response bodies are byte-bounded, errors are mapped explicitly, and the service bearer token is never returned to the client.
- Presents target date and origin exactly as returned by the service. Null predictions render as unavailable. Persistence is described as carrying forward the last observation. Experimental current inference remains unavailable according to service safeguards; replay is explicitly retrospective. Retrospective evaluation metrics are labeled as such.
- Keeps all ten supported source commodities selectable, while forecast actions remain limited to Tomato, Onion, and Potato. An unsupported commodity can still show stored observations.
- Disabled the fabricated illustrative harvest examples and the demand forecast UI within Market Insights. The demand API now requires authentication and rejects responses marked `demo_mode`, returning 503 instead of exposing illustrative demand as actual intelligence.
- Added safe example configuration for the two server-only forecasting environment variables.

## Files created or modified by ML-10

- `src/app/api/market-prices/forecast/route.ts` — authenticated current forecast and replay-options proxy.
- `src/components/marketplace/market-price-intelligence.tsx` — actual observations, historical visualization, comparison and forecast UI.
- `src/components/marketplace/market-insights.tsx` — targeted integration and explicit disabled states for unsupported harvest/demand intelligence.
- `src/app/api/market-prices/route.ts` — bounded series/history response metadata used by the integration.
- `src/app/api/ai/demand-forecast/route.ts` — authentication and demo-response rejection.
- `python-services/price-forecast/main.py` — authenticated, metadata-only replay date endpoint.
- `.env.example` — server-only price forecast URL/token placeholders.
- `ML_10_MARKET_INSIGHTS_INTEGRATION_REPORT.md` — this report.

The workspace has other uncommitted files, including files in some of the same ML-8B/ML-9 directories. Do not treat the entire current `git status` as ML-10 changes.

## API contracts and data flow

### Market observations

`GET /api/market-prices?mode=series&limit=500` returns the authenticated user's bounded stored observations and selector values derived from those rows. `GET /api/market-prices?mode=history&commodity=...&district=...&market=...&limit=180` returns a bounded market series. Empty results are returned as empty observations and are not interpreted as upstream API failures. RLS remains in effect; this path uses the session Supabase client, not the service-role key.

### Current forecast

The browser sends only `{mode, commodity, district, market_key, method, horizon_days}` to `POST /api/market-prices/forecast`. The route queries the protected Supabase observation table and sends FastAPI the exact current schema: identity, horizon, method and server-derived `observations` with reporting date, min/max/modal values, unit, variety/grade and synchronization metadata. The service computes forecast origin and target dates. A missing observation set returns `current_observations_required`; stale/insufficient history statuses and null predictions remain intact.

### Historical replay

`GET /api/market-prices/forecast?commodity=...&district=...&market_key=...` proxies the service's protected `/replay-options` endpoint and exposes a maximum of 180 valid dates. Replay POST includes `mode: historical_replay`, selected origin, supported identity, method `experimental_ml`, and horizon; it sends no browser or live observation rows. The UI marks it as historical and uses `is_current_forecast` from the response.

### Source and units

Historical UI observations come from the stored government records in Supabase, not the unlicensed research parquet. Historical research data remains inside the forecast service. All government source price values are labeled with unverified units. No conversion, farmer listing comparison, savings, margin, or profit calculation was added.

## Security controls

- Both forecasting routes and the market-price read route require an authenticated app identity.
- Current forecast observations are read from Supabase on the server; strict Zod validation prevents unknown browser fields, including injected observations.
- Forecast and replay calls use the server-only service token, bounded observation counts, request input size, response bytes, and explicit abort timeouts.
- Service URLs/tokens and service-role credentials are not bundled into client components.
- Existing Supabase RLS remains the market data read boundary. No database writes or migrations were performed.
- Demand forecasts marked as illustrative demo responses are rejected by the app API.

## Verification

### Automated checks completed

- `npm run build` — passed; Next.js production build generated the new dynamic forecast route.
- `npx tsc --noEmit` — passed after the build regenerated Next.js route types.
- Targeted ESLint across the final market-price routes/components and demand route — passed.

### Checks attempted but unavailable

- `npm run test:market-prices` could not start its test module: Node 24 failed in `uv_os_get_passwd` with `ENOMEM` while `tsx` requested host user information. No assertions ran.
- Price forecast Python unit tests and syntax compilation could not run: the documented `D:\AgriBridge-ML\.venv\Scripts\python.exe` was denied by the execution environment, and `py -3` reported no installed Python interpreter.
- Safe read-only checks against `127.0.0.1:8004` found no reachable forecast service. Health and unauthorized endpoint behavior could not be observed.
- No real browser session or hosted Supabase integration was available during this implementation. The verified hosted observation counts in the user request were not re-queried.

### Pending real-browser and service verification

After the owner starts the service with the updated `main.py`, configures the server-only variables, and runs the app, verify the `/marketplace` page while signed in. Check populated and empty commodities, district/market selection, same-date comparisons, observation gaps, no Capsicum aliasing, Persistence and all horizons, experimental current unavailable status, a valid model replay, stale data and service-down messages, and signed-out access. Confirm actual listing prices remain separate from government prices. This report does not claim browser or hosted verification.

## Remaining limitations

- `PRICE_FORECAST_SERVICE_URL` and token need to be set in the Next.js server environment. The changed Python service needs a restart before replay options exist.
- The configured local service at port 8004 was unreachable from this execution environment.
- Current and historical source units remain unverified. Experimental current inference must stay unavailable under ML-9 policy.
- Historical research data redistribution permission remains unresolved. Only date metadata is exposed by replay options.
- The Supabase accepted-observation set is sparse; empty selectors and limited chart coverage are expected. No synthetic values fill those gaps.
- Focused route-level regression tests for the new forecast proxy are still needed. The existing market-price test command failed before test discovery due to the host Node runtime issue; automated verification is limited to type-check, lint/build and that failed test attempt.

## Owner verification commands (PowerShell)

```powershell
Set-Location D:\AgriBridge\AgriBridge
$env:PRICE_FORECAST_SERVICE_URL = 'http://127.0.0.1:8004'
# Set PRICE_FORECAST_SERVICE_TOKEN in the trusted server process/environment; do not paste it into browser code.
npm run dev
```

In another PowerShell window, verify protected service behavior without printing the token:

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:8004/health'
try { Invoke-RestMethod -Uri 'http://127.0.0.1:8004/capabilities' } catch { $_.Exception.Response.StatusCode.value__ }
```

Run the project checks when the host runtime is available:

```powershell
Set-Location D:\AgriBridge\AgriBridge
npx tsc --noEmit
npx eslint src/app/api/market-prices/route.ts src/app/api/market-prices/forecast/route.ts src/app/api/ai/demand-forecast/route.ts src/components/marketplace/market-insights.tsx src/components/marketplace/market-price-intelligence.tsx
npm run test:market-prices
npm run build
```

## Browser routes and scenarios

- `/marketplace` — signed-in view with stored observations: switch commodities, district, market, and horizons; compare markets with the same reporting date; inspect varieties/grades and synchronization time.
- `/marketplace` with a supported commodity having no stored observation — verify the explicit empty state.
- `/marketplace` with Capsicum — verify no Chilly Capsicum mapping and no forecast action.
- `/marketplace` — select Tomato, Onion, or Potato and run Persistence and experimental ML for 1, 3, and 7 days; inspect origin/target dates and availability.
- `/marketplace` — enable historical replay and choose a date returned by the service; verify it is clearly labeled retrospective and never shown as a current forecast.
- Stop the forecast service and reload/run forecast — verify bounded unavailable messaging.
- Sign out and revisit `/marketplace` API-backed insights — verify authenticated API behavior and no observation leak.
- Open the Harvest Estimate and Demand Forecast tabs — verify unsupported synthetic examples remain disabled with explanatory states.
