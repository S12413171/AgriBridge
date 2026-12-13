# AgriBridge Price Forecast Service

Separate FastAPI service for the trusted V2 research artifacts. It listens on `127.0.0.1:8004` for local use and does not connect to Supabase or hold database credentials.

## Setup and startup (PowerShell)

The existing ML environment already contains the observed numerical/model package versions. It does not currently contain FastAPI or Uvicorn. Install the pinned service requirements into a dedicated environment before starting the service:

```powershell
Set-Location D:\AgriBridge\AgriBridge
& 'C:\Users\Dell\AppData\Local\Programs\Python\Python313\python.exe' -m venv .venv-price-forecast
& .\.venv-price-forecast\Scripts\python.exe -m pip install -r .\python-services\price-forecast\requirements.txt
$env:PRICE_FORECAST_SERVICE_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:PRICE_FORECAST_HISTORICAL_PATH = 'D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet'
$env:PRICE_FORECAST_MODEL_DIR = 'D:\AgriBridge\AgriBridge\models\price-forecast'
& .\.venv-price-forecast\Scripts\python.exe -m uvicorn main:app --app-dir .\python-services\price-forecast --host 127.0.0.1 --port 8004
```

Keep the generated token in the trusted server environment. Do not put it in browser code, source control, or logs. The service validates artifact SHA256 and model metadata during startup. `GET /health` is public and reports readiness without paths or secrets. `/capabilities`, `/forecast`, and `/readiness` require `Authorization: Bearer <PRICE_FORECAST_SERVICE_TOKEN>`.

## Local historical-research demonstration

The Next.js historical proxy accepts `HISTORICAL_RESEARCH_LOCAL_DEMO=true` only while `NODE_ENV=development`. The repository's `npm run dev` binds Next.js to `127.0.0.1`; keep the Python service on `127.0.0.1` as shown above. Do not expose either service through a LAN bind, reverse proxy, tunnel, or port forward. This is a local development demonstration gate, not evidence of dataset redistribution rights or source-unit verification.

Set the flag and the same service token in the Next.js server environment (for example, in the developer's ignored `.env.local` or the PowerShell process that starts Next.js). The flag does not enable historical access in production. `HISTORICAL_RESEARCH_PUBLIC_ACCESS` remains a separate setting with its existing public authorization requirements. Browser-controlled headers and query parameters are not used to establish local access. Service-token authentication remains mandatory between Next.js and Python.

## API behavior

- Supported identity: historical V2 market series in the Maharashtra historical artifact, and only Tomato, Onion, and Potato.
- Supported horizons: 1, 3, and 7 calendar days.
- `method: persistence` is the validation-selected method. For a fresh observed price it carries that price forward. The response explicitly says it is not a learned trend.
- `method: experimental_ml` is available only for `mode: historical_replay`. Current ML inference remains unavailable until recent reporting history and price-unit compatibility are verified.
- Historical replay requires an observed origin date, uses only historical rows on or before that date, has `is_current_forecast: false`, and identifies historical source units as unverified.
- Current calls require bounded recent observations from a trusted caller. A server-side integration should retrieve them through the existing authenticated Next.js market-price read route, whitelist only the forecast input fields (`district`, `market_key`, `commodity`, `reporting_date`, `min_price`, `max_price`, `modal_price`, `price_unit`, `variety`, `grade`, and optional original commodity/synchronization timestamp), validate the identity and bounded result, then call this service. This service itself never reads the database.
- Reporting dates determine forecast origin. `last_synchronized_at` is accepted as separate metadata and never treated as a reporting date.
- Price units remain unverified. No conversion is performed, and historical/live magnitudes are never combined. Future combined inference must fail closed until unit compatibility is verified and its migration/source provenance has been reviewed.
- A safe future unit rollout must first verify the source unit against authoritative AGMARKNET documentation and representative records, retain original source values, record the verified unit and provenance explicitly (in a reviewed additive schema change if persistence is needed), and introduce any derived conversion as a separate value keyed by that unit. Historical model compatibility must be re-evaluated before allowing mixed-source ML inference. This service does none of that work automatically.
- Valid persistence exclusions/unavailable results are structured responses. Invalid request structures receive HTTP 422; bad service authentication receives 401; an inference timeout returns 503.

Example replay body for a historical source row:

```json
{
  "mode": "historical_replay",
  "district": "Nagpur",
  "market_key": "nagpur",
  "commodity": "Potato",
  "horizon_days": 1,
  "method": "experimental_ml",
  "forecast_origin": "2025-01-01"
}
```

Experimental replay origins must be in the validation/test period (from `2024-01-01`); earlier origins are rejected because the serialized estimator was trained through `2023-12-31`. This prevents replay from evaluating a date the fitted model has already seen during training.

## Read-only market readiness

`POST /readiness` is protected by the same service token and accepts up to 10,000 current observations from a trusted server-side caller. The caller should retrieve the current rows through the existing read-only market-price API; this Python service does not connect to Supabase and never writes data. The request body is capped at 2 MB.

The report includes each historical market series and any current-feed-only series, its actual available reporting dates, latest reporting date and age, recent 7/14/30-calendar-day coverage, exact-calendar lag availability, rolling-window observation counts, exact historical identity compatibility, source-unit status, and per-series experimental-ML readiness with blocker reasons. A repeated sync date remains one reporting date; absent dates are never filled. Freshness, minimum reporting days, identity matching, and unit blocks use `forecasting.py`'s existing policy and current-forecast path.

The diagnostic is read-only and does not enable experimental forecasting. Persistence remains the validation-selected current method; XGBoost artifacts remain experimental candidates. No number of elapsed days, coverage increase, or diagnostic result automatically changes the current forecast method.

Example request shape (the trusted caller supplies the rows):

```json
{
  "observations": [
    {
      "district": "Nagpur",
      "market_key": "nagpur",
      "commodity": "Tomato",
      "reporting_date": "2026-12-07",
      "min_price": 1000,
      "max_price": 1200,
      "modal_price": 1100,
      "price_unit": "unverified"
    }
  ]
}
```

Send this to `POST /readiness` with `Authorization: Bearer <PRICE_FORECAST_SERVICE_TOKEN>`. Do not send the service token from browser code.

## Configuration

- `PRICE_FORECAST_SERVICE_TOKEN` — required secret for protected endpoints.
- `PRICE_FORECAST_HISTORICAL_PATH` — read-only V2 `market_daily_prices.parquet`; defaults to `data/market_daily_prices.parquet` in the repository root.
- `PRICE_FORECAST_MODEL_DIR` — trusted local model artifact directory; defaults to repository `models/price-forecast`.
- `PRICE_FORECAST_MAX_STALENESS_DAYS` — provisional current observation age bound, default `3`, allowed `0..14`.
- `PRICE_FORECAST_PERSISTENCE_MIN_DAYS` — provisional distinct reporting-day minimum, default `1`, allowed `1..30`.
- `PRICE_FORECAST_EXPERIMENTAL_MIN_DAYS` — provisional distinct reporting-day minimum, default `21`, allowed `7..90`.
- `HISTORICAL_RESEARCH_LOCAL_DEMO` — set to `true` only for local Next.js development bound to loopback; ignored unless `NODE_ENV=development`.
- `HISTORICAL_RESEARCH_PUBLIC_ACCESS` — existing public-display authorization gate; do not enable without the required authorization.
- `PRICE_FORECAST_HISTORICAL_OPTIONAL` — set to `true` only for an explicitly approved model-only/persistence deployment. It permits startup and the `/forecast` persistence method without a historical parquet, while historical replay remains disabled and experimental ML remains unsupported. It is false by default and is not evidence of dataset authorization.
- `PRICE_FORECAST_PERSISTENCE_ONLY` — set to `true` for the simplest persistence-only deployment. It disables model loading and historical replay; only carry-forward persistence is served and no model or historical dataset upload is required.

These are conservative operational gates, not scientifically validated thresholds. The default experimental threshold plus the current unit guard blocks today's single-report live series from ML inference.

The local historical graph uses recorded modal prices from the external V2 parquet only. It does not derive or fill missing minimum/maximum prices. Its unit remains unverified. Historical XGBoost inference is replay-only, uses the selected origin and earlier rows, and must not be presented as a current forecast. Current persistence behavior remains unchanged.

## Render deployment

Create a Render Web Service using **Docker**, leave **Root Directory** blank, set **Dockerfile Path** to `python-services/price-forecast/Dockerfile`, leave build and start commands empty, and set **Health Check Path** to `/health`. The image pins the current joblib/scikit-learn/XGBoost/Pandas/NumPy/PyArrow versions, runs one Uvicorn worker, and sets numerical-library thread limits to one.

The XGBoost models and research parquet are not committed. The three model files are ignored by Git; the parquet is outside this repository. The tracked manifest pins all four artifact sizes and SHA-256 values. The dataset redistribution status remains unresolved. Do not upload or deploy the historical dataset until its redistribution rights are confirmed.

After authorization is confirmed, from the repository root run:

```powershell
.\python-services\price-forecast\scripts\New-PriceForecastArtifactSecret.ps1 -ConfirmHistoricalDatasetRedistributionAuthorized
```

The helper verifies each local artifact against the tracked manifest, packages them, uploads the bundle to the existing private `model-artifacts` bucket, and writes a temporary signed-download URL without printing it. It requires the private Supabase settings in the ignored local `.env.local`; the service-role key is used only by the local helper and is not placed in the image. Uploading the parquet redistributes it and therefore requires explicit authorization. Signed URLs expire; refresh the secret immediately before any uncached Render build.

In Render **Secret Files**, add a file named exactly `price-forecast-artifact-url` containing the helper-generated URL. This file is passed to the Docker build as a BuildKit secret; the Dockerfile downloads the archive and verifies exact contents, sizes, and hashes before the artifacts enter the image. Never put the URL in Git, build arguments, normal environment variables, or application logs. Keep the bucket private.

Set these Render environment variables:

| Variable | Value |
| --- | --- |
| `PRICE_FORECAST_MODEL_DIR` | `/app/models/price-forecast` |
| `PRICE_FORECAST_HISTORICAL_PATH` | `/app/data/market_daily_prices.parquet` |
| `PRICE_FORECAST_SERVICE_TOKEN` | A high-entropy secret, also set in Vercel |
| `PORT` | Supplied by Render; do not set manually |

Set Vercel's server-only `PRICE_FORECAST_SERVICE_URL` to the Render service URL and `PRICE_FORECAST_SERVICE_TOKEN` to the same secret. Never expose the token through a `NEXT_PUBLIC_*` variable.

Check service readiness:

```powershell
curl.exe -fsS https://<price-forecast-service>.onrender.com/health
```

Expect HTTP 200 and `"status":"ready"` only when all three models, nonempty historical data, and service-token configuration are present. Historical endpoints remain service-token protected and retain their existing research-authorization behavior. Free-tier memory use has not been measured.

## Local tests

With the research environment and its read-only research artifacts available:

```powershell
& 'D:\AgriBridge-ML\.venv\Scripts\python.exe' -m unittest discover -s '.\python-services\price-forecast\tests' -v
```

No data is copied from the historical parquet into this repository. Its licensing/redistribution status has not been resolved; the owner must confirm permission before distributing or hosting it.
