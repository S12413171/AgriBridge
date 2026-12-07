# ML-9 Forecast Service Implementation Report

## Changes made

Created the standalone `python-services/price-forecast/` service with modular V2 feature engineering, a read-only historical provider, model registry, forecast policies, token security, FastAPI endpoints, tests, and operational documentation. Copied the three specified trusted joblib artifacts to `models/price-forecast/`; original research files were not modified. No UI, Next.js, Supabase, migration, RLS, YOLO, blockchain, or model training files were changed by this implementation.

Files created:

- `python-services/price-forecast/main.py`
- `python-services/price-forecast/feature_engineering.py`
- `python-services/price-forecast/data_provider.py`
- `python-services/price-forecast/model_registry.py`
- `python-services/price-forecast/forecasting.py`
- `python-services/price-forecast/security.py`
- `python-services/price-forecast/model_manifest.json`
- `python-services/price-forecast/requirements.txt`
- `python-services/price-forecast/README.md`
- `python-services/price-forecast/tests/test_forecasting.py`
- `models/price-forecast/xgboost_1d.joblib`
- `models/price-forecast/xgboost_3d.joblib`
- `models/price-forecast/xgboost_regularized_7d.joblib`

The root `ML_9_FORECAST_SERVICE_REPORT.md` is this report. The separate research workspace remains the source for the historical parquet and trained artifacts. Historical data was not copied into the application repository.

## Architecture and model selection

The service binds to `127.0.0.1:8004` in the documented development command. It exposes public `/health` and token-protected `/capabilities` and `/forecast`. It has no Supabase client, service-role key, or direct database access. Current observations are request data supplied by a trusted server caller; the documented integration path is the existing authenticated Next.js read API, followed by validation and a bounded service request. No Next.js integration was added.

Persistence is the validation-MAE selected baseline at all horizons: 1-day MAE `208.6165`, 3-day MAE `282.7712`, and 7-day MAE `363.2152`. A current Persistence result carries the latest fresh observed value forward and explicitly labels this as not a learned trend. XGBoost 1-day, XGBoost 3-day, and XGBoost Regularized 7-day are identified as experimental candidates, not production-selected models. Their retrospective test results are in the manifest; they are not described as accuracy and do not determine production selection.

Current experimental inference returns a structured unavailable result until there are at least 21 distinct recent reporting days (provisional default) and source price-unit compatibility is verified. Since units remain unverified, the service does not combine current live prices with historical price values. Persistence uses only the current source observation and does not perform conversion. Historical replay can use historical source units, but is marked `mode`/source as replay and always returns `is_current_forecast: false`.

## Trusted artifacts and manifest

Research metadata was read from each serialized artifact using the existing ML Python interpreter. All three contain the expected fitted pipeline, ordered 26-column feature list, horizon, model name, and `training_target_end = 2023-12-31`. The registry verifies SHA256 and metadata before loading trusted local files once at startup. It never accepts paths or serialized artifacts from requests.

| Horizon | Model | Role | SHA256 |
|---|---|---|---|
| 1 day | XGBoost | experimental_ml_candidate | `01f133eb5bd7726ee6997d2cb4969ed10073172fe6e095e62a51ac3380da247d` |
| 3 days | XGBoost | experimental_ml_candidate | `d6755434363b38df3daeb7704e414b26de822f70bbcc79ffb26e56121ea30fc1` |
| 7 days | XGBoost Regularized | experimental_ml_candidate | `1f968b509e0eaab5533655629c7310913a05e01662c08cc18172ce60f77c23ba` |

`model_manifest.json` records the feature schema, train/validation/test split policy, artifact hashes, cutoff, selection roles, and actual validation/test metrics from the V2 reports. Test MAE/RMSE/MAPE/R2 are retrospective metrics, not a claim of real-time forecast performance.

## Data and feature parity

The configured default historical path is `D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet`. Its inspected schema is `district`, `market_key`, `commodity`, `arrival_date`, `modal_price`; 182,017 rows; normalized daily market medians; dates represented as datetime; positive modal prices; date range `2020-01-01` through `2026-04-20`. SHA256: `cc5e12b4790a633a046ca03bb8efc9f7e886da7e2c90a9b23bb6872a98468c6b`. Provenance is the existing V2 feature pipeline (`scripts/03_clean_historical_data.py` and `scripts/09_feature_engineering_v2.py`). The artifact ends more than seven months before the single current reporting day `2026-12-06`; no missing months are filled. Redistribution/license permission is unresolved.

Feature generation reproduces V2 exact daily calendars; missing days remain null; lags are calendar-day shifts; rolling windows include the origin with `min_periods=1` and pandas sample standard deviation; reporting counts and ratio-minus-one changes match V2; calendar fields use pandas day-of-week/day-of-year and month sine/cosine. Inference passes the saved ordered features into the saved fitted pipeline; it does not refit imputers or encoders, includes no future target columns, rejects invalid/nonfinite predictions, and clips output at zero like training.

District aliases and conservative market-key normalization match the research cleaning script. Branch suffixes are preserved and normalized market series collisions are rejected as ambiguous. Recent observations are grouped as market-day median modal prices across variety/grade, following the historical data grain. Conflicts for the same reporting date/variety/grade are rejected. The future merge helper is disabled unless units are explicitly verified; when enabled, an overlapping live row deterministically replaces the historical row and any differing value is returned as an explicit conflict record. The current path never silently averages cross-source conflicts.

No price unit has been inferred or converted. A future safe rollout requires authoritative source verification, retention of original source values and provenance, explicit stored unit metadata if needed through a separately reviewed additive migration, and renewed model/source compatibility checks before enabling merged current inference. No migration was added for this service.

## Coverage policy

Supported commodities are Tomato, Onion, and Potato; horizons are 1, 3, and 7 days; identities must exist as a unique series in the Maharashtra historical artifact. Current records are checked for matching identity, positive finite prices, min/modal/max ordering, reporting date not in the future, consistent unit labels, duplicate conflicts, and an observation limit of 500. Reporting date, not synchronization time, determines forecast origin.

Default operational thresholds are provisional: maximum current age 3 days, Persistence minimum 1 distinct reporting day, experimental ML minimum 21 distinct reporting days. They are environment-configurable within bounded ranges and are not scientifically validated. Stale values return `stale_data`; inadequate experimental coverage returns `insufficient_history`; no unavailable result contains a fabricated prediction.

## Security

Protected endpoints use a dedicated `PRICE_FORECAST_SERVICE_TOKEN` and constant-time `hmac.compare_digest`; health exposes only readiness/version. Requests reject extra fields, cap the body at 1 MB even without Content-Length, cap observations at 500, validate dates and numeric prices, and use a 30-second inference timeout. The service requires exact supported identities and does not accept URLs, user-selected model paths, or uploaded model data. It holds no database credentials. The existing UI and authenticated read route were not changed.

## Dependencies

The existing ML interpreter reported: Python `3.13.1`, NumPy `2.5.5`, pandas `3.1.2`, scikit-learn `1.9.1`, XGBoost `3.4.1`, joblib `1.6.0`, pyarrow `26.0.1`. FastAPI and Uvicorn were not installed there. Their pins (`fastapi==0.115.8`, `uvicorn[standard]==0.34.0`) reuse the exact pins in the existing sibling `veg-quality/requirements.txt`; they are declared but were not installed during this task. No software was installed or upgraded.

## Test results

Command executed with the existing research interpreter:

```powershell
& 'D:\AgriBridge-ML\.venv\Scripts\python.exe' -m unittest discover -s 'python-services\price-forecast\tests' -v
```

Result: **13 tests passed**. Coverage includes integrity and loading of all model artifacts, real feature parity against V2 parquet, model prediction parity against saved retrospective predictions for all three horizons, missing calendar dates/no future rows, Persistence semantics, stale and insufficient-history responses, input price/unit conflicts, explicit source conflict precedence, unsupported commodity/series rejection, district and market alias normalization with branch preservation and ambiguous collision rejection, historical replay labeling, exact out-of-sample replay prediction parity and pre-training replay rejection, and constant-time token helper authorization cases.

FastAPI endpoint-level HTTP tests, TypeScript checks, and ESLint were not run: the change adds no TypeScript, and the available ML interpreter lacks FastAPI, Uvicorn, Pydantic, pytest, and HTTPX. No additional software was installed. Python source syntax was checked with `py_compile` after implementation. A full Next.js build was not repeated because the owner had already verified it and this change does not touch the UI/TypeScript build graph.

## Manual commands

Required environment variables are `PRICE_FORECAST_SERVICE_TOKEN` (required secret), `PRICE_FORECAST_HISTORICAL_PATH` (defaults to the research parquet path), and `PRICE_FORECAST_MODEL_DIR` (defaults to the repository model directory). Optional bounded safeguards are `PRICE_FORECAST_MAX_STALENESS_DAYS`, `PRICE_FORECAST_PERSISTENCE_MIN_DAYS`, and `PRICE_FORECAST_EXPERIMENTAL_MIN_DAYS`.

Exact setup/startup PowerShell commands (dependency provisioning is owner-run; it was not executed during this task):

```powershell
Set-Location D:\AgriBridge\AgriBridge
& 'C:\Users\Dell\AppData\Local\Programs\Python\Python313\python.exe' -m venv .venv-price-forecast
& .\.venv-price-forecast\Scripts\python.exe -m pip install -r .\python-services\price-forecast\requirements.txt
$env:PRICE_FORECAST_SERVICE_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:PRICE_FORECAST_HISTORICAL_PATH = 'D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet'
$env:PRICE_FORECAST_MODEL_DIR = 'D:\AgriBridge\AgriBridge\models\price-forecast'
& .\.venv-price-forecast\Scripts\python.exe -m uvicorn main:app --app-dir .\python-services\price-forecast --host 127.0.0.1 --port 8004
```

An authenticated historical replay request (run in PowerShell after startup):

```powershell
$headers = @{ Authorization = "Bearer $env:PRICE_FORECAST_SERVICE_TOKEN" }
$body = @{
  mode = 'historical_replay'
  district = 'Nagpur'
  market_key = 'nagpur'
  commodity = 'Potato'
  horizon_days = 1
  method = 'experimental_ml'
  forecast_origin = '2025-01-01'
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8004/forecast' -Headers $headers -ContentType 'application/json' -Body $body
```

Experimental replay dates before `2024-01-01` are rejected: the artifacts were fitted through `2023-12-31`, so such a replay would not be out-of-sample.

Representative current experimental response for only one fresh report (example response fields; price value redacted):

```json
{
  "status": "insufficient_history",
  "unavailable_reason": "insufficient_recent_reporting_days",
  "commodity": "Onion",
  "district": "Ahilyanagar",
  "market_key": "ahmednagar",
  "forecast_origin": "<latest reporting date>",
  "target_date": "<origin plus horizon>",
  "horizon_days": 1,
  "current_observed_price": "<validated source value>",
  "predicted_price": null,
  "price_unit_status": "unverified",
  "method": "experimental_ml",
  "selection_role": null,
  "is_current_forecast": true
}
```

## Remaining limitations

- FastAPI and Uvicorn have not been installed in the available ML environment, so HTTP startup/endpoint behavior needs owner verification in a provisioned service environment.
- The existing market-price read path is authenticated for application users; no server-to-server proxy or UI integration was added. A trusted Next.js caller still needs to invoke the Python endpoint without exposing its token to a browser.
- Live and historical price units and historical redistribution permission remain unverified. Current experimental inference stays blocked, no conversion occurs, and historical replay must not be shown as current data.
- The history is old relative to the current single-day live observations; missing recent months are not interpolated.
- Provisional operational freshness/history thresholds require owner review against future real coverage.
- Historical replay is retrospective in source units and does not establish production forecast quality.
