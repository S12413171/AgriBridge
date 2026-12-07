# ML_10D Historical Forecast and Multilingual Correction Report

## Historical data diagnosis

The historical parquet at `D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet` contains 182,017 rows.

Verified schema:
- `district`: string
- `market_key`: string
- `commodity`: string
- `arrival_date`: datetime
- `modal_price`: float64

Actual date coverage:
- Earliest: 2020-01-01
- Latest: 2026-04-20
- Commodity coverage: Tomato, Onion, Potato

The dataset contains only a modal price. It does not contain minimum or maximum prices. Minimum and maximum ranges cannot be reconstructed from it.

Its source unit is not verified and it is not authorized for public redistribution in the reviewed workspace. The application keeps this data local to the FastAPI service and does not expose the complete parquet or unrestricted downloads.

## Historical chart correction

The historical trend now:
- Shows recent government observations separately.
- Provides 7-day, 30-day, 90-day and 1-year controls for the selected research-history range.
- Uses chronological observations and genuine gaps.
- Uses a compact single-observation view when only one observation is available.
- Keeps research history separate from government observations because source-unit compatibility is unverified.
- Returns only a bounded projection of up to 365 observations through the Next.js proxy.

The previous one-point chart remains valid for government history when only one government reporting date is stored; it is not presented as a trend.

## Forecast chart correction

The Generate Forecast action now requests the 1-day, 3-day and 7-day horizons together.

The forecast result chart includes:
- The actual observed origin as a separate point.
- Separate returned 1-day, 3-day and 7-day target-date predictions.
- Distinct solid actual and dashed forecast styles.
- Compact observed/predicted summary cards.
- Returned target dates and origin dates.
- Partial/unavailable horizon handling.
- No interpolated intermediate days.

Persistence continues to carry the latest modal price forward as a flat baseline. Experimental current inference remains blocked by source-unit and recent-coverage safeguards.

## Historical replay

Historical replay now uses the replay-only FastAPI paths and supports selection of actual historical commodities, districts and markets. Replay origin dates are retrieved from the service rather than hardcoded.

Actual replay requests:
- 1 day
- 3 days
- 7 days
- XGBoost for supported replay origins

Historical replay remains explicitly labeled retrospective and is never represented as a current forecast.

## Government historical retrieval

The current public AGMARKNET endpoint in use is suitable for the narrow public read and synchronization architecture but does not provide a locally verified unlimited historical API contract in this implementation.

No hosted database backfill or hosted database write was executed.

## Navigation icons and alignment

- Restored the existing animated dock icon treatment beside navigation labels.
- Preserved Crop Marketplace, For Farmers, How It Works, Market Insights and About Us desktop links.
- Corrected responsive dock breakpoint behavior.
- Marketplace comparison height is dynamic for the number of available markets.
- Chart tooltips use theme variables and readable foreground/card colors.
- Single-market comparison is compact and does not fabricate or stretch additional bars.

## Multilingual implementation

Implemented the third language in the existing provider and persistence architecture:
- English: `en`
- हिन्दी: `hi`
- मराठी: `mr`

The public navbar and portal utility header now use globe-icon language dropdowns. The selected language persists in `app_language`, updates the document language attribute, and survives navigation.

Marathi labels were added for core navigation and Market Insights, Harvest Estimate, Demand Forecast and forecasting terminology.
The remaining application-wide legacy dictionary is not fully translated; untranslated legacy strings continue to use the existing English/fallback behavior. This report does not claim complete application-wide localization.

The RAG assistant now accepts Marathi in its language type and has Marathi control text. Agricultural answer quality in Marathi is not claimed as independently validated.

## Harvest and demand states

Harvest Estimate and Demand Forecast now use consistent cards with meaningful status, purpose and data requirements. They do not display fake harvest dates, demand volumes, confidence values or recommendations.

## Modified files

- `src/contexts/LanguageContext.tsx`
- `src/components/shared/navbar.tsx`
- `src/components/shared/portal-header.tsx`
- `src/components/assistant/assistant-panel.tsx`
- `src/lib/ai/assistant-page-context.ts`
- `src/components/marketplace/market-insights.tsx`
- `src/components/marketplace/market-price-intelligence.tsx`
- `src/app/api/market-prices/historical/route.ts`
- `python-services/price-forecast/main.py`
- `python-services/price-forecast/data_provider.py` remains unchanged; local-only historical access continues to use the existing provider

## Tests

Passed:
- `npx tsc --noEmit`
- Targeted ESLint for modified TypeScript and React files
- Market Insights integration tests: 13 passed
- Market-price/AGMARKNET tests: 26 passed
- `npm run build`

## Browser verification

Verified:
- Public `/market-insights` route loads without login.
- Actual government observation loaded: Tomato, APMC Rahata, 925 modal, 350 minimum, 1500 maximum, reporting date 2026-12-06.
- The public language dropdown changes English to Hindi and Marathi.
- Hindi and Marathi tab labels render.
- Browser locale date formatting changes for Hindi and Marathi.
- Recent government observation is displayed separately from research history.
- Single-observation coverage is compact and clearly labeled.
- Historical research endpoint returned 503 in the browser because the external FastAPI historical service is not currently configured/reachable in this environment.

The following could not be fully verified automatically:
- 1280, 1440, 1536 and 1920 exact viewport screenshots.
- Authenticated buyer, farmer and admin portal behavior.
- Successful historical replay and model predictions because the FastAPI service was not reachable/configured.
- Dark-mode chart tooltip interaction across all charts.

## Remaining blockers

- Start and expose the authenticated FastAPI service with `PRICE_FORECAST_SERVICE_URL` and `PRICE_FORECAST_SERVICE_TOKEN`.
- Verify the historical FastAPI host can read `D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet`.
- Decide public redistribution authorization for the historical research dataset.
- Complete application-wide Marathi translation coverage if required.
- Verify the official AGMARKNET historical API for lawful, source-compatible backfill before applying any migration or hosted write.

## Owner-side verification commands

```powershell
cd D:\AgriBridge\AgriBridge
npm run test:market-prices
node --conditions=react-server --import tsx --test scripts/ml10b-market-insights.test.mjs scripts/ml10c-public-access.test.mjs
npx tsc --noEmit
npm run build

cd D:\AgriBridge-ML
.\.venv\Scripts\python.exe -c "import pandas as pd; df=pd.read_parquet('data/features_v2/market_daily_prices.parquet'); print(df.shape); print(df.arrival_date.min(), df.arrival_date.max())"
```

No migrations were created or executed, no hosted writes were performed, no model artifacts were changed and no unrelated application functionality was modified.
