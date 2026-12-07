# ML-10E Localization, Forecast and Theme Report

## Root causes

1. Marathi was a two-language fallback extension: only 43 of 1198 declared translation entries had Marathi values. The homepage, dashboards and many forms remained English.
2. Dark-mode overrides reused `text-neutral-800` and `dark:bg-neutral-100`, making text and native controls difficult to read in dark surfaces.
3. Forecast data was generated from three separate horizons but the chart used categorical horizon labels instead of actual calendar dates.
4. Replay-origin 504 responses came from repeated FastAPI dataframe filtering and cold Next.js replay-option requests. The Next proxy also had a 5-second upstream timeout.
5. Historical research data was reachable through the bounded historical proxy even though redistribution authorization had not been resolved.

## Implemented corrections

### Localization

- Added Marathi support to the existing `LanguageContext` and assistant page-context types.
- Public navbar and portal utility header use one compact globe language dropdown for English, Hindi and Marathi.
- Language persists in `app_language` and updates `document.documentElement.lang`.
- Added Marathi navigation, portal, hero, footer, Market Insights, commodity, district, market, forecast and unavailable-state terminology.
- Canonical backend and database values remain unchanged.
- Locale-aware date formatting is used by Market Insights.
- Native select and option colors now use semantic theme variables.
- Added `npm run test:i18n` with explicit coverage reporting.

Current audit:
- 1198 declared translation entries.
- 43 entries contain Marathi values.
- English and Hindi key representation passed.
- The remaining application-wide untranslated legacy strings are explicit exceptions, not silently claimed as complete localization.

### Theme and contrast

- Replaced dark-mode `text-neutral-800` overrides with `dark:text-neutral-200` across React source files.
- Replaced repeated `dark:bg-neutral-100` surfaces with `dark:bg-card-hover`.
- Added native `select` and `option` theme colors.
- Added visible focus outlines for links, buttons and selects.
- Historical range buttons retain separate active and inactive text/background states.
- Chart axes, legends and tooltip containers use card, foreground and muted semantic variables.

### Forecast visualization

- Current Generate Forecast requests 1, 3 and 7 horizons as a single all-horizon action.
- Removed the redundant interactive horizon selector.
- Persistence values are identical for 1, 3 and 7 days and are explicitly explained as a last-observed-price baseline.
- Forecast chart X-axis now uses calendar timestamps rather than categorical horizon names.
- Actual origin, 1-day, 3-day and 7-day target dates are separate points.
- Added forecast-origin reference line, adaptive Y-axis padding and numeric ticks.
- Added absolute and percentage change cards relative to the origin.
- Added target-date actual observation support when authorized historical observations are available.
- Connecting forecast segments are described as visual guides, not additional predictions.
- Added explicit 19 April 2026 replay limitation: 3-day and 7-day targets are outside the 20 April 2026 research end date.

### Replay and historical endpoint performance

- Added FastAPI startup/reuse indexes for historical commodity, district and market series.
- Added replay-option caching by commodity/district/market key.
- Added Next.js replay-option in-memory response cache for 5 minutes.
- Increased replay proxy upstream timeout from 5 seconds to 8 seconds only after cache/index optimization.
- Added cancellation on frontend replay selector changes.
- Kept stale-response and partial forecast handling in the existing request flow.

Measured replay-option latency:
- Cold first options: approximately 1628-1819 ms across Tomato/Nagpur, Potato/Nagpur and Onion/Ahilyanagar.
- Warm Next.js cache: 24-35 ms for repeated Potato/Nagpur requests.
- Historical series proxy: 79 ms with 52 Potato markets.
- FastAPI `/health`: ready in 111 ms initially and effectively 0 ms on subsequent local checks.

### Research data restrictions

- `/api/market-prices/historical` now fails closed by default unless `HISTORICAL_RESEARCH_PUBLIC_ACCESS=true`.
- Browser request returned HTTP 403 for the research history endpoint.
- This prevents public redistribution of the restricted parquet projection until owner authorization is recorded.

## Runtime verification

Verified against the running Next.js and FastAPI services:

- Persistence forecast, Tomato/Ahilyanagar/rahata:
  - 1 day: 925
  - 3 days: 925
  - 7 days: 925
  - Origin: 2026-12-06
  - Targets: 2026-12-07, 2026-12-09 and 2026-12-13
- Historical replay, Potato/Nagpur/nagpur, origin 2025-01-01:
  - Observed origin: 2000
  - 1 day: 1968.63232421875
  - 3 days: 1970.69970703125
  - 7 days: 1891.703369140625
- Government browser verification: Tomato/Ahilyanagar/APMC Rahata, modal 925, minimum 350, maximum 1500, reporting date 2026-12-06.
- Light and dark screenshots were inspected for the public Market Insights header and language dropdown.
- Marathi switching and locale date formatting were verified in the browser.
- Public route loaded without login.

## Data readiness findings

- V2 historical parquet: 182017 rows, 2020-01-01 through 2026-04-20.
- Dataset has only modal price; minimum and maximum are unavailable.
- Its unit and redistribution authorization remain unverified.
- Hosted government history remains too limited for current experimental ML inference.
- AGMARKNET 2.0 is available as an authorized official interface, but the actual historical API contract and usage permissions were not verified in this session.
- data.gov.in returned HTTP 403 to automated fetching, so historical API authorization cannot be claimed from that check alone.
- No source-unit compatibility or exact-market identity conversion was assumed.
- No migration, hosted write or model retraining was performed.

## Files modified

- `src/contexts/LanguageContext.tsx`
- `src/lib/ai/assistant-page-context.ts`
- `src/components/assistant/assistant-panel.tsx`
- `src/components/shared/navbar.tsx`
- `src/components/shared/portal-header.tsx`
- `src/components/marketplace/market-price-intelligence.tsx`
- `src/components/marketplace/market-insights.tsx`
- `src/app/api/market-prices/forecast/route.ts`
- `src/app/api/market-prices/historical/route.ts`
- `src/app/globals.css`
- `python-services/price-forecast/main.py`
- `scripts/i18n-localization-audit.test.mjs`
- `package.json`

Representative theme overrides across existing components were also corrected in bulk to replace unsafe dark neutral text/background combinations.

## Tests

Passed:
- `npx tsc --noEmit`
- Targeted ESLint
- `npm run test:i18n`
- 13 Market Insights integration tests
- 26 market-price/AGMARKNET tests
- 13 Python forecasting tests
- `npm run build`

## Browser scenarios

Verified:
- English, Hindi and Marathi selector switching.
- Public Market Insights route.
- Light and dark top-navigation screenshots.
- Real government observations.
- Hindi and Marathi locale date formatting.
- Research-history 403 restriction.
- Replay option API and runtime replay predictions.

Not fully verified:
- Authenticated buyer/farmer/admin portal layout at every requested viewport.
- Complete application-wide Marathi translation coverage.
- Dark-mode tooltips in every historical/comparison chart.
- A public recent-government backfill or source-unit-compatible current XGBoost readiness.

## Remaining blockers

- Owner approval is required for historical research redistribution.
- Owner approval is required before AGMARKNET historical backfill or hosted database writes.
- Official historical AGMARKNET data.gov permissions, unit mappings and identity compatibility must be reviewed.
- Only 43 of 1198 keys currently have explicit Marathi values. Complete application-wide localization remains a scoped follow-up.
- Current experimental ML remains blocked until unit compatibility and recent valid coverage are proven.
