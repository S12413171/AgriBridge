# ML-11A Historical Data Acquisition and Current ML Readiness Report

## Executive result

**Current XGBoost forecasting remains blocked.** No tested official source supplied an authorized, unit-verified, market-compatible 30-, 60-, or 90-day Maharashtra history suitable for a safe backfill. The official data.gov.in feed provided current daily rows, but date filtering did not demonstrate historical query support. AGMARKNET 2.0's observed historical API returned HTTP 403. e-NAM exposed only a short date window in its public page, and the page's read requests returned HTTP 500 with empty bodies in this test.

No sample records were saved, no backfill/importer was added, no data was written to Supabase, and no model, forecast safeguard, migration, or dataset was changed. That is deliberate: source permissions, units, historical coverage, and market identity are not sufficiently verified.

## Sources investigated and requests tested

### 1. data.gov.in / AGMARKNET current daily prices

- Official resource ID: `9ef84268-d588-465a-a308-a864a43d0070`
- Resource API: <https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070>
- Resource catalogue page: <https://www.data.gov.in/resource/current-daily-price-various-commodities-various-markets-mandi>
- Existing request implementation: [agmarknet.ts](./src/lib/market-prices/agmarknet.ts)
- Request form used by the integration:
  `GET <resource>?api-key=[redacted]&format=json&offset=0&limit=500&filters[state]=Maharashtra&filters[commodity]=<commodity>`
- The configured API key was not included in this report or logged.

Observed results:

- Bounded requests for Tomato, Onion, and Potato returned HTTP 200 with 23, 33, and 18 records respectively; all records in those results were dated **2026-12-07**.
- Historical `filters[arrival_date]` experiments did not establish usable range querying: multiple distinct current-date filters returned the same current-day Tomato rows, while a tested 2025 date returned zero rows. The date filter's historical behavior is therefore **unverified**, not a proven archive interface.
- A separate local public API snapshot returned 121 observations, all dated **2026-12-06**, with synchronization timestamp `2026-12-06T19:38:56.228517+00:00`. This is a separate cached snapshot, not an additional historical source.
- The API record fields include state, district, market, commodity, variety, grade, arrival date, and min/max/modal prices. The response fields and existing normalizer do not establish the price denominator or measurement unit. The integration correctly retains `price_unit: unverified`.

The public resource page and the official Open Government Data License URL could not be retrieved successfully in this investigation (the catalogue page returned HTTP 403; the license PDF fetch failed at transport level). API accessibility does **not** by itself prove permission to retain or redistribute the response. Usage and redistribution rights remain unresolved.

### 2. AGMARKNET 2.0 historical reports

- Official site: <https://agmarknet.gov.in/>
- API host referenced by its public application bundle: `https://api.agmarknet.gov.in/v1/`
- Observed historical route pattern: `/prices-and-arrivals/date-wise/specific-commodity`, with `year`, `month`, `includeExcel`, `stateId`, and `commodityId` parameters.

A direct read-only request to the observed historical route returned **HTTP 403** from the upstream nginx layer. No access restriction was bypassed. A valid commodity ID and a successful authenticated/authorized historical request were not established; the trial's provisional commodity ID is not treated as valid evidence. Consequently, this test does not establish that the route is unavailable to authorized users, nor that it provides a usable public historical API.

### 3. e-NAM

- Public trade-data page: <https://enam.gov.in/dashboard/trade-data>
- Public live-price page: <https://enam.gov.in/dashboard/live_price>
- Public page scripts reference the following read routes:
  - `POST /Liveprice_ctrl/states_name_live`
  - `POST /Liveprice_ctrl/trade_data_list`
  - `POST /Liveprice_ctrl/commodity_names`
  - `POST /Liveprice_ctrl/trade_data_list_1`
- The page sends `fromDate` and `toDate`; the commodity report also sends `commodity`.

The live-price page returned HTTP 200. Its rendered date inputs exposed a bounded window around **2026-11-30 through 2026-12-07** (the `fromDate` maximum was the preceding day); this does not demonstrate 30/60/90-day history. Read-only POST requests following the page's visible fields for `states_name_live`, `commodity_names`, and Tomato/Onion/Potato `trade_data_list_1` were made within the displayed date window. Each returned **HTTP 500 with an empty body** in this test, so no usable rows or actual price history were obtained. This is an observed test result, not a claim that the service always fails.

The page exposes price labels/fields but did not provide verified unit-denominator, aggregation, historical coverage, market-ID mapping, or reuse/redistribution terms in the tested responses. A label such as “Price in Rs.” is not enough to establish Rs/quintal or Rs/kg.

### 4. Other sources and rights status

No additional source was found with verified machine-readable Maharashtra daily market observations, source-unit documentation, compatible market identity, historical date coverage, and reuse permission. The existing evidence is insufficient to identify a suitable authorized alternative.

| Requirement | Finding |
|---|---|
| Official source identity | data.gov.in and e-NAM official pages were accessed; AGMARKNET 2.0 route was discovered in its public app bundle |
| Historical date filtering | Not verified for data.gov.in; AGMARKNET route returned 403; e-NAM visible date window is short and its tested reads returned 500 |
| Price unit | Unverified for both the research series and tested live feed; e-NAM's visible labels do not establish the denominator |
| Aggregation compatibility | Not verified; the V2 target is daily modal price, and other source aggregation semantics were not proven equivalent |
| Commodity identity | Tomato, Onion, and Potato labels were returned by the live source; equivalence of varieties/grades is not established |
| Market identity | Exact normalized identities match for 45 series; one source identity did not map and was not fuzzy-matched |
| Permission to store/redistribute | Unresolved; no affirmative authorization was verified |

## Research dataset and coverage

Read-only inspection of `D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet` found:

- **182,017** market-day rows in **245** market series, spanning **2020-01-01–2026-04-20**.
- 25 districts and 133 distinct market keys.
- Tomato: 61,019 rows / 70 series; Onion: 82,638 / 123; Potato: 38,360 / 52.
- The research series contains daily modal prices but no verified price-unit field. Its values were not copied into this report or a new file.
- The separate raw 2026 research parquet was previously inspected as 33,321 Maharashtra rows from 2026-01-01 through 2026-04-20; it does not extend the dataset beyond that end date and does not provide verified unit metadata.

Relative to the observed current date **2026-12-07**, the V2 parquet contains:

| Window | Date interval (exclusive start, inclusive end) | Rows | Series with rows |
|---|---|---:|---:|
| Previous 30 days | 2026-11-07–2026-12-07 | 0 | 0 |
| Previous 60 days | 2026-10-08–2026-12-07 | 0 | 0 |
| Previous 90 days | 2026-09-08–2026-12-07 | 0 | 0 |

The unfilled gap begins after **2026-04-20**. In particular, none of the 245 V2 series provides research observations in the requested current 30/60/90-day windows.

No authorized historical sample was acquired in this task: **0 records saved; 0 unique reporting dates; commodity-, district-, and market-wise acquired coverage is 0.** Duplicate and invalid-row counts are not applicable because no usable historical response was acquired. No missing dates were filled or inferred.

## V2 feature and model compatibility

The inspected pipeline in [09_feature_engineering_v2.py](</D:/AgriBridge-ML/scripts/09_feature_engineering_v2.py>) constructs one exact daily calendar per `(district, market_key, commodity)` series and leaves non-reporting dates missing. Features use:

- Current price and exact-calendar lags at 1, 3, 7, 14, and 30 days.
- Rolling means, standard deviations, and reporting counts over 7, 14, and 30 calendar days (`min_periods=1`).
- Exact-calendar 7- and 14-day price changes and calendar/seasonality features.
- Exact future calendar-day targets at 1, 3, and 7 days; missing target dates are not filled.

The service implementation in [feature_engineering.py](</D:/AgriBridge/AgriBridge/python-services/price-forecast/feature_engineering.py>) matches this calendar behavior. The trained artifacts and manifest were not changed. The three deployed V2 artifacts match the manifest hashes, declare 26 ordered features, and have a training target cutoff of **2023-12-31**. Validation selected Persistence rather than an XGBoost candidate for each horizon; this investigation does not change model selection.

The numerical model preprocessor uses median imputation with missing-value indicators, so exact-calendar lag values can remain missing without fabricating dates or prices. That does not relax the current service's separate requirement for at least 21 distinct recent reporting days for experimental ML. Having historical lag rows is not sufficient to make current inference ready: current observations are not merged with research history while source units remain unverified. Its existing safeguards remain enabled.

## Current-market readiness

The current local public market-price response was read without authentication. It returned 121 observations from the official data.gov.in resource, all reporting on 2026-12-06. Among Tomato, Onion, and Potato there were 46 source market/commodity identities:

- **45** identities matched exact normalized V2 series: Tomato 17/70, Onion 16/123, Potato 12/52.
- **1** Onion identity did not match a V2 series: `Ahilyanagar / omchatinya multi state agro purpose co-op society, dist ahilyanagar`. It was not mapped to another market.
- Each matched series had exactly one current reporting date, which is below the 21-day service threshold.
- Running the existing current experimental-ML path against the 45 matched identities returned `insufficient_history: insufficient_recent_reporting_days` for all 45. The unit-compatibility check remains an additional independent blocker.

**Classification rule:** “Partially ready” means an exact normalized historical-series match and one recent official observation exist, but required recent coverage and/or unit verification are missing. “Unavailable” means the current feed has no exact identity match for that V2 series. No series is “Ready for further inference validation.”

| Commodity | V2 series | Partially ready (exact identity, 1 date) | Unavailable (no current identity match) | Ready |
|---|---:|---:|---:|---:|
| Tomato | 70 | 17 | 53 | 0 |
| Onion | 123 | 16 | 107 | 0 |
| Potato | 52 | 12 | 40 | 0 |
| **Total** | **245** | **45** | **200** | **0** |

### Matched-market detail

Each row below has one official observation dated **2026-12-06**. Historical row counts and date spans are from the existing V2 series; they do not prove source-unit or market-branch equivalence.

| Commodity | District | Canonical market key | V2 rows | V2 reporting-date span | Readiness |
|---|---|---|---:|---|---|
| Onion | Ahilyanagar | `rahata` | 959 | 2020-01-03–2026-04-14 | Partially ready |
| Onion | Amravati | `amrawati(frui & veg. market)` | 1,288 | 2020-01-01–2026-04-15 | Partially ready |
| Onion | Chhatrapati Sambhajinagar | `chattrapati sambhajinagar` | 1,627 | 2020-01-02–2026-04-20 | Partially ready |
| Onion | Dharashiv | `dharashiv` | 781 | 2020-01-10–2026-04-19 | Partially ready |
| Onion | Jalgaon | `bhusaval` | 1,318 | 2021-01-01–2026-04-16 | Partially ready |
| Onion | Nagpur | `ramtek` | 733 | 2020-01-02–2026-04-05 | Partially ready |
| Onion | Pune | `junnar` | 467 | 2020-01-02–2026-04-19 | Partially ready |
| Onion | Pune | `junnar(narayangaon)` | 777 | 2022-06-23–2026-04-10 | Partially ready |
| Onion | Pune | `junnar(otur)` | 438 | 2020-01-05–2026-04-05 | Partially ready |
| Onion | Pune | `pune` | 1,647 | 2020-01-01–2026-04-20 | Partially ready |
| Onion | Pune | `pune(manjri)` | 1,585 | 2020-05-15–2026-04-03 | Partially ready |
| Onion | Pune | `pune(moshi)` | 1,586 | 2020-05-18–2026-04-17 | Partially ready |
| Onion | Pune | `pune(pimpri)` | 1,739 | 2020-01-01–2026-04-14 | Partially ready |
| Onion | Satara | `satara` | 1,506 | 2020-01-02–2026-04-20 | Partially ready |
| Onion | Solapur | `akluj` | 573 | 2020-01-02–2026-03-27 | Partially ready |
| Onion | Solapur | `mangal wedha` | 1,062 | 2020-01-01–2026-04-18 | Partially ready |
| Potato | Ahilyanagar | `rahata` | 1,314 | 2020-01-02–2026-04-19 | Partially ready |
| Potato | Amravati | `amrawati(frui & veg. market)` | 1,347 | 2020-01-01–2026-04-19 | Partially ready |
| Potato | Chhatrapati Sambhajinagar | `chattrapati sambhajinagar` | 1,599 | 2020-01-01–2026-04-19 | Partially ready |
| Potato | Nagpur | `ramtek` | 782 | 2020-01-02–2026-04-14 | Partially ready |
| Potato | Pune | `junnar` | 307 | 2020-01-02–2026-04-16 | Partially ready |
| Potato | Pune | `junnar(narayangaon)` | 608 | 2022-06-23–2026-04-15 | Partially ready |
| Potato | Pune | `junnar(otur)` | 458 | 2020-01-05–2026-04-19 | Partially ready |
| Potato | Pune | `pune` | 1,634 | 2020-01-01–2026-04-20 | Partially ready |
| Potato | Pune | `pune(manjri)` | 1,450 | 2020-09-16–2026-04-14 | Partially ready |
| Potato | Pune | `pune(moshi)` | 1,608 | 2020-05-18–2026-04-06 | Partially ready |
| Potato | Satara | `satara` | 1,397 | 2020-01-02–2026-04-13 | Partially ready |
| Potato | Solapur | `akluj` | 1,362 | 2020-01-25–2026-04-19 | Partially ready |
| Tomato | Ahilyanagar | `rahata` | 1,324 | 2020-01-02–2026-04-14 | Partially ready |
| Tomato | Amravati | `amrawati(frui & veg. market)` | 1,342 | 2020-01-01–2026-04-19 | Partially ready |
| Tomato | Chhatrapati Sambhajinagar | `chattrapati sambhajinagar` | 1,643 | 2020-01-01–2026-04-20 | Partially ready |
| Tomato | Dharashiv | `dharashiv` | 91 | 2020-07-17–2025-12-30 | Partially ready |
| Tomato | Jalgaon | `bhusaval` | 1,345 | 2021-01-01–2026-04-16 | Partially ready |
| Tomato | Kolhapur | `kolhapur` | 1,681 | 2020-01-01–2026-04-20 | Partially ready |
| Tomato | Nagpur | `kalmeshwar` | 1,697 | 2020-01-01–2026-04-15 | Partially ready |
| Tomato | Nagpur | `ramtek` | 1,244 | 2020-01-01–2026-04-09 | Partially ready |
| Tomato | Pune | `pune` | 1,655 | 2020-01-01–2026-04-20 | Partially ready |
| Tomato | Pune | `pune(manjri)` | 1,675 | 2020-05-15–2026-04-19 | Partially ready |
| Tomato | Pune | `pune(moshi)` | 1,631 | 2020-05-18–2026-04-20 | Partially ready |
| Tomato | Pune | `pune(pimpri)` | 1,878 | 2020-01-01–2026-04-14 | Partially ready |
| Tomato | Raigad | `panvel` | 1,180 | 2020-01-03–2026-04-20 | Partially ready |
| Tomato | Satara | `phaltan` | 958 | 2020-01-01–2026-04-19 | Partially ready |
| Tomato | Satara | `satara` | 1,622 | 2020-01-01–2026-04-19 | Partially ready |
| Tomato | Solapur | `akluj` | 812 | 2020-01-01–2026-04-03 | Partially ready |
| Tomato | Solapur | `mangal wedha` | 1,688 | 2020-01-01–2026-04-19 | Partially ready |

The 200 unavailable series are individually classified unavailable because none has an exact current-feed identity match. Per-commodity counts are shown above; no fuzzy market matching, branch merging, or fallback mapping was used.

## Backfill decision

**No backfill implementation is feasible on the evidence available.** The required source contract is not established: no tested endpoint provided usable recent historical rows together with verified units, exact market/commodity identity, and reuse rights. Implementing import, deduplication, or hosted upsert behavior against an unverified source would risk silently mixing incompatible price scales or unauthorized observations.

No local research sample was persisted, no hosted write or migration was attempted, and no current-ML readiness safeguard was weakened. Existing AGMARKNET ingestion and secured database-write pathways remain unchanged.

### Owner actions required before an implementation can be prepared

Obtain and provide all of the following from the data owner/provider:

1. Written permission covering historical retrieval, local retention, model use, and any intended public display or redistribution.
2. A documented, authorized historical query/export contract with date filters, pagination/rate limits, and Maharashtra coverage.
3. Official unit and aggregation definitions for min/max/modal prices, including whether the target is rupees per quintal or another denominator.
4. Stable commodity, market/branch, variety, and grade identifiers or an authoritative mapping to the existing V2 identities.
5. A permitted sample/export covering the missing period, with original source fields and reporting dates intact.

After those approvals, the next engineering step is an offline-only dry-run that reports schema validity, date coverage, duplicate/conflict counts, identity mapping, unit compatibility, and exact-calendar feature readiness. Hosted writes, migrations, public exposure, and retraining would still require separate explicit owner approval.

There is intentionally **no ingestion/backfill command to run now**: no authorized historical source contract or compatible input file exists, and no importer was added.

The immediate owner action is to obtain the provider approvals and documented export contract above; an export command cannot be specified safely until the provider identifies the authorized interface. The existing safeguard regression command can be rerun from PowerShell as follows:

```powershell
Set-Location 'D:\AgriBridge\AgriBridge\python-services\price-forecast'
$env:PRICE_FORECAST_TEST_ML_ROOT = 'D:\AgriBridge-ML'
& 'D:\AgriBridge-ML\.venv\Scripts\python.exe' -m unittest discover -s tests -p 'test_forecasting.py' -v
```

## Verification and files

- Read-only local public API request: HTTP 200, 121 observations, one reporting date; response data was not saved.
- Read-only API/source investigations: data.gov.in current records and date-filter tests; AGMARKNET historical route returned 403; e-NAM page returned 200 and tested public reads returned 500 with empty bodies.
- Runtime readiness calculation: 45 matched series classified partially ready; the current experimental-ML path returned `insufficient_history: insufficient_recent_reporting_days` for all 45.
- Focused Python regression suite: **13 tests passed** (`test_forecasting.py`), covering V2 feature parity, artifact hashes, units, current safeguards, and replay.
- `npx tsc --noEmit`: passed.
- `npx eslint src/lib/market-prices/agmarknet.ts`: passed.
- No UI, localization, theme, forecast algorithm, TypeScript, migration, or model code was modified. A production build was not run because this task added only a research report and did not change application code.
- New file: `ML_11A_HISTORICAL_DATA_ACQUISITION_REPORT.md`.
- Existing uncommitted workspace changes were preserved. No commit or push was made.

## Remaining blockers

- Historical government date-range access has not been demonstrated.
- Official reuse/redistribution rights remain unresolved.
- Price units and source aggregation compatibility are unverified.
- Market/branch and variety/grade identity equivalence is incomplete.
- The current source provides only one reporting date for each of 45 matched series, while the service requires at least 21 and applies a separate unit-compatibility safeguard.

Until these blockers are resolved, current XGBoost forecasts must remain unavailable; Persistence and historical replay retain their existing distinct behavior.
