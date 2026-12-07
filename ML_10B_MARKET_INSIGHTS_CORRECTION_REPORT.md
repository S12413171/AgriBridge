# ML-10B Market Insights Correction Report

## Root cause

The page and the successful manual request used the same path and filters: `/api/market-prices?mode=series&limit=500`. There was no frontend parameter mismatch.

The actual defect was request timing and error handling in the Market Insights client. Before this correction, the component issued that request from a mount-only `useEffect` without consulting the app's asynchronous `useAuth()` state. `useAuth()` first resolves the Supabase session and role asynchronously (`src/hooks/useAuth.ts`); the market API independently authenticates from the SSR cookie via `getAuthenticatedIdentity()`. Thus the client could ask before authentication/session initialization was complete, receive a 401 or another non-OK response, and never try again because the effect had no auth dependency or retry. The catch converted every failure to the same “Sign in and try again” message. A later manual request, after auth had initialized, could succeed with the same URL.

Supporting references:

- [market-price-intelligence.tsx](/D:/AgriBridge/AgriBridge/src/components/marketplace/market-price-intelligence.tsx:12) now reads the established auth state, waits at line 40, sends the same-origin request at line 45, and distinguishes 401 from other failures at lines 51–55.
- [useAuth.ts](/D:/AgriBridge/AgriBridge/src/hooks/useAuth.ts:56) resolves the session asynchronously.
- [market-prices/route.ts](/D:/AgriBridge/AgriBridge/src/app/api/market-prices/route.ts:10) authenticates using the SSR session and returns the top-level `source` and `observations` fields.
- [client-data.ts](/D:/AgriBridge/AgriBridge/src/lib/market-prices/client-data.ts:30) validates that actual response shape.

No browser network trace of the failed first request was available in this workspace, so its exact HTTP status was not captured. The auth race and one-shot failure path are directly confirmed in the former implementation and match the supplied successful manual request evidence. Browser acceptance is still required to confirm the rendered correction in the owner's signed-in session.

## Corrections

- Wait for app authentication initialization before loading observations; use the existing same-origin Supabase cookie flow, without adding a browser bearer token.
- Abort stale requests when auth state changes. Retry is available after a data error and after a sign-in requirement.
- Validate the response contract, including top-level `source` and an `observations` array with finite prices.
- Distinguish loading, auth-required, API/parse failure, successful empty response, and commodity/market with no matching observations.
- Derive commodity districts and markets from observations, choose the first valid district/market, and recompute dependent selections when a filter changes.
- Clear an old forecast when its market selection changes. Keep replay dates tied to their series identity so dates from a previous selection cannot be submitted.
- Add explicit history and replay-option error states with retry actions. An error no longer appears as “limited coverage” or “no valid dates.”
- Keep forecast failures separate from observation failures, so a failed forecast does not hide successfully loaded market data.
- Keep existing Price Prediction, Harvest Estimate, and Demand Forecast tab controls interactive. Harvest and Demand continue to show explicit unavailable explanations rather than synthetic content.
- Add shared pure parsing, auth-state, market-selection, and forecast-control helpers with focused regression tests.

## Files changed in ML-10B

- `src/components/marketplace/market-price-intelligence.tsx`
- `src/lib/market-prices/client-data.ts`
- `scripts/ml10b-market-insights.test.mjs`
- `ML_10B_MARKET_INSIGHTS_CORRECTION_REPORT.md`

Previously uncommitted ML-10 implementation files and unrelated workspace changes were preserved.

## Regression and verification results

- Focused ML-10B tests: **9 passed** using deterministic test fixtures. The fixtures are explicitly labeled in the test file and are not asserted to be hosted records.
- `npx tsc --noEmit`: passed.
- Targeted ESLint for the Market Insights UI, market-price helpers/routes, and demand route: passed.
- `npm run build`: passed.
- Safe direct checks against the local forecasting service: `/health` returned ready; unauthenticated `/capabilities` and `/replay-options` returned 401.
- Authenticated service checks used the local server token without printing it. For the supplied Pune Tomato observation dated `2026-12-06` (600/1400/1000, unit unverified), Persistence returned 1000 for 1, 3, and 7 days with service-originated targets `2026-12-07`, `2026-12-09`, and `2026-12-13`.
- Pune Tomato historical replay options returned 180 dates. Experimental ML replay succeeded for 1, 3, and 7 days at the latest valid historical source date `2026-04-20`; each response had `is_current_forecast: false` and a non-null prediction.
- Experimental current ML with the one-day observation returned `insufficient_history` / `insufficient_recent_reporting_days` with a null prediction. A stale observation returned `stale_data` with a null prediction. Unsupported Brinjal inference was rejected.

The local checks directly exercised FastAPI, not an authenticated browser request through the Next.js proxy. Next.js server auth, Supabase read flow, and UI rendering still need the owner’s browser session for end-to-end confirmation.

## Remaining limitations

- No browser-driving session was available here. The owner should confirm that the signed-in homepage now loads the supplied actual observations and that all three tabs respond.
- Forecast service behavior was directly verified, but the Next.js-to-FastAPI proxy was not invoked using a browser's authenticated cookies in this environment.
- Automated route tests inspect the server contract and safeguards but do not mock Supabase or execute the route handler end to end.
- The existing source-unit, sparse-coverage, and historical redistribution limitations remain unchanged. Current experimental ML remains blocked by the service's existing coverage and unit checks.

## Local verification commands (PowerShell)

```powershell
Set-Location D:\AgriBridge\AgriBridge
node --experimental-strip-types --test scripts/ml10b-market-insights.test.mjs
npx tsc --noEmit
npx eslint src/components/marketplace/market-price-intelligence.tsx src/components/marketplace/market-insights.tsx src/lib/market-prices/client-data.ts src/app/api/market-prices/route.ts src/app/api/market-prices/forecast/route.ts src/app/api/ai/demand-forecast/route.ts
npm run build
```

## Browser acceptance scenarios

1. Start Next.js and sign in through the normal app flow. Open the homepage and navigate to Market Insights. Confirm Tomato loads the actual stored Pune/APMC Pune row dated `2026-12-06` with modal value `1000` and unit `unverified`.
2. Change commodity, district, and market. Confirm each dependent dropdown selects a valid available option and the displayed observations, same-date comparison, and history update.
3. Simulate a temporary API failure, then retry. Confirm it is shown as an API failure, not as an empty commodity. Confirm a successful empty response is presented separately.
4. For Tomato, Onion, and Potato, request Persistence horizons 1, 3, and 7 days. Confirm the origin and target dates are those returned by the API and the baseline description remains visible.
5. Request current experimental ML with limited current coverage. Confirm it stays unavailable with no numeric prediction.
6. Enable historical replay, choose an offered date, and request the 1-day, 3-day, and 7-day experimental models. Confirm every result remains labeled Historical replay and is not called a current forecast.
7. Stop the forecast service and retry a forecast/replay-options request. Confirm the visible error and Retry action do not erase loaded market observations.
8. Click Price Prediction, Harvest Estimate, and Demand Forecast tabs. Confirm the price panel and the two explicit unavailable explanations appear on each selection.
