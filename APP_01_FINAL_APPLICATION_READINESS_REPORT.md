# APP-01 Final Application Readiness Report

**Repository:** `D:\AgriBridge\AgriBridge`
**Checkpoint reviewed:** `c1993cb`
**Outcome:** Focused corrections and safe cleanup completed. Nothing was committed, pushed, deployed, migrated, or changed in a hosted database.

## 1. Confirmed defects and root causes

- **Login animation presented fabricated details as operational facts.** It included invented supplier names, quantities, order references, certification/grade claims, route distance, savings, and online-status claims. These were hardcoded demonstration content without evidence or a clear illustrative label.
- **A translation key was missing.** The application used `insights.harvest.grade`, but the key was not present in the English, Hindi, or Marathi dictionaries. Several Marathi Market Insights strings were also inconsistent or duplicated English phrasing.
- **The signed-in homepage used a role-scoped endpoint for a public preview.** It waited for authentication loading but did not check whether a user was signed in. `/api/inventory` intentionally returns a farmer's own inventory to farmers, so that response could be presented as public marketplace activity.
- **Two static regression assertions had drifted from current location-picker UI/validation.** They expected the former “Detect My Location” label and a former single-result geocoder shape although the component now uses “Use current location” and validates an array of geocoded results.

No reproducible defect was found in focused profile-location writes, inventory mutations, physical-verification safeguards, order lifecycle, dispatch snapshots, or backend role authorization checks; the homepage presentation issue above was corrected.

## 2. Corrections implemented

- Replaced the login animation's fabricated operational details with generic illustrative labels and an explicit disclaimer. Preserved animation, layout, styling, and authentication behavior. Updated `scratch/verify_login.js` assertions to match.
- Added `insights.harvest.grade` in all three languages; corrected the identified Marathi Market Insights and homepage proof-strip inconsistencies. Added translation regression coverage. No global DOM mutation or observer was introduced.
- Prevented authenticated homepage sessions from fetching/rendering the public listing preview. The API and its authorization rules were not changed. Added a localized notice for the hidden signed-in preview.
- Updated the location regression assertions to match the current button label and array validation behavior.
- Added `.vercelignore` to keep separately hosted Python services, model assets, and local diagnostics out of the Vercel upload. Added Git ignore rules for local price-forecast artifacts and regenerated hosted query output.
- Updated README and setup guidance with the current framework version, language support, production environment requirements, and migration-set caution.

## 3. Deleted files and justification

The following unused Next.js starter assets had no application, test, or documentation references:

- `public/file.svg`
- `public/globe.svg`
- `public/next.svg`
- `public/vercel.svg`
- `public/window.svg`

No other file was deleted. A final reference search found no references to these assets.

## 4. Archived files and locations

Copies were written under `D:\AgriBridge-Archive\PreDeployment-Cleanup`, preserving relative paths. SHA-256 hashes were checked before source removal; the archive currently contains 13 files totaling 121,767 bytes.

Root-level reports:

- `D:\AgriBridge-Archive\PreDeployment-Cleanup\AI_01_MARKET_PRICE_ASSISTANT_INTEGRATION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\AI_02_INTELLIGENT_DECISION_SUPPORT_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\BLOCKCHAIN_SEC_01_DEPENDENCY_REMEDIATION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_11D_CLOUD_SYNC_CONNECTIVITY_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_13A_HISTORICAL_CHART_RECOVERY_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_14A_MIGRATION_SAFETY_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_14B_POSTGRES_VALIDATION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_14_MARKET_INSIGHTS_COMPLETION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_16_FINAL_FORECAST_ACCESS_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\ML_17_RESEARCH_DEMONSTRATION_RESTORATION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\SEC_01_DEPENDENCY_SECURITY_REMEDIATION_REPORT.md`
- `D:\AgriBridge-Archive\PreDeployment-Cleanup\UI_01_TYPOGRAPHY_AND_CONTRAST_REPORT.md`

Archived generated query output:

- `D:\AgriBridge-Archive\PreDeployment-Cleanup\blockchain\test\hosted-catalog-results.txt`

## 5. Files and evidence preserved

- `blockchain/proposed-migration-020.sql` remains untracked and unchanged. It is byte-identical to `supabase/migrations/020` (SHA-256 `609A31BC8869744DDA8C72D7EEA09EDB89E2C145986F5909A9EED7D7022D8ECC`) and is referenced by tests, documentation, and validation scripts; removing it would break those workflows.
- The tracked implementation/research reports were retained as evidence: `BLOCKCHAIN_B4_IMPLEMENTATION_REPORT.md`, `BLOCKCHAIN_B5_FINAL_REPORT.md`, `BLOCKCHAIN_IMPLEMENTATION_REPORT.md`, `ML_8A_IMPLEMENTATION_REPORT.md`, `ML_8B_HARDENING_REPORT.md`, `ML_8B_LIVE_DATA_REPORT.md`, `ML_8B_POSTGRES_VALIDATION_REPORT.md`, `ML_9_FORECAST_SERVICE_REPORT.md`, `ML_10_MARKET_INSIGHTS_INTEGRATION_REPORT.md`, `ML_10B_MARKET_INSIGHTS_CORRECTION_REPORT.md`, `ML_10C_PUBLIC_MARKET_INSIGHTS_AND_NAVIGATION_REPORT.md`, `ML_10D_HISTORICAL_FORECAST_AND_MULTILINGUAL_REPORT.md`, `ML_10E_LOCALIZATION_FORECAST_AND_THEME_REPORT.md`, `ML_10F_COMPLETE_LOCALIZATION_REPORT.md`, `ML_10G_MARKET_PRICE_API_RELIABILITY_REPORT.md`, `ML_11A_HISTORICAL_DATA_ACQUISITION_REPORT.md`, `ML_11C_AUTOMATED_MARKET_SYNC_REPORT.md`, and `ML_12_FINAL_INTEGRATION_AND_SIGNOFF_REPORT.md`.
- The 15 remaining `scratch` diagnostics were retained because their current use could not be disproved: `audit.js`, `check_i18n.js`, `check_styles.js`, `e2e_qa_audit.js`, `route_diagnostics.js`, `test_inventory_persistence.js`, `test_order_detail.js`, `test_route_api.js`, `verify_admin.js`, `verify_farmer_html.js`, `verify_footer.js`, `verify_hero.js`, `verify_html.js`, `verify_login.js`, and `verify_marketplace_grid.js`. They are excluded from Vercel uploads.
- All model weights, manifests, research datasets/evaluation evidence, Python service source and dependency manifests, package manifests/lockfiles, migrations/RLS policies, tests, workflows, environment templates, and unique referenced assets were preserved. `models/price-forecast` is ignored by Git to prevent accidental publication, not deleted; both it and `models/vegqual` are excluded from Vercel uploads.
- No other duplicate or unused production component or asset was confirmed. No dependencies were removed.

## 6. Repository size

Measurements exclude `.git`, `node_modules`, `.next`, Python virtual environments, and cache/test-output directories from the source-tree figure. They include source, documentation, templates, and retained model assets.

- Recorded pre-cleanup source-tree measurement after report archival but before archiving the hosted query output: **32,605,879 bytes**.
- Current source tree after adding this report: **32,580,849 bytes** across 476 files.
- Net difference from that recorded snapshot: **25,030 bytes smaller**. This includes the report and subsequent code/documentation changes, so it is not a pure deletion total.
- The archived reports total **80,910 bytes**; the archived hosted output is **40,857 bytes**; the five removed starter assets total **3,314 bytes**.
- The pre/post figures are approximate as a pure cleanup comparison because source, translations, and deployment documentation also changed between measurements.

Current local generated/dependency directories (not removed):

| Directory | Bytes |
|---|---:|
| `node_modules` | 847,742,440 |
| `.next` | 623,881,732 |
| `python-services/price-forecast/.venv` | 495,613,601 |
| `python-services/veg-quality/.venv` | 1,157,580,925 |
| `.git` | 30,559,364 |

The model files measured locally are approximately 1,327,823 bytes under `models/price-forecast` and 5,509,658 bytes under `models/vegqual`. These are retained, not part of the Vercel upload.

## 7. Validation results

- Root TypeScript: `npx tsc --noEmit` — **passed**.
- Scoped ESLint for changed application and test files — **passed**.
- Focused application regression suite — **100/100 passed**, covering profile locations, inventory, supplier matching, verification, order/dispatch lifecycle, authorization, historical access, and localization.
- Localization audit — **passed**, 1,429/1,429 keys represented in English, Hindi, and Marathi; no English-copy Marathi entries; no hardcoded JSX candidates; React-driven localization check passed.
- Production build: `npm run build` — **passed**; Next.js generated all routes.
- Production dependency audit: `npm audit --omit=dev` — **0 vulnerabilities**.
- `node --check scratch\verify_login.js` — **passed**.
- `git diff --check` — **passed**. Final search found no references to the deleted starter assets.
- Python tests and blockchain TypeScript validation were not run because no Python service or blockchain contract/worker code was changed.
- No browser session, live production integration, hosted database operation, migration, demo reset, commit, push, or deployment was performed.

## 8. Deployment blockers and optional improvements

### Release blockers

1. **Supabase migration state must be reconciled before release.** The repository contains migrations 001–024 and 026; migration 025 is absent. Existing setup documentation records a historical ledger observation dated 2026-12-01, not a current deployment check. Verify the target project's current ledger and release only the approved pending migrations. No migration was applied during this task.
2. **Configure the required Vercel Supabase environment.** The safe template contains placeholders only. Do not copy local values into source control or expose server-only keys.
3. **Python services are not a Vercel deployment.** The repository has Python requirements manifests but no service Dockerfiles, compose files, Kubernetes manifests, or separate cloud deployment configuration. `.vercelignore` deliberately excludes `python-services/` and `models/`. If a Python-backed feature is required, deploy its service separately, configure an externally reachable URL and private token, and provision its model/data artifacts.
4. **Do not enable public historical research without authorization.** The research dataset's redistribution permission and source-unit compatibility remain unresolved. Historical local demonstration is development-only; public historical access is separately gated and must remain disabled until written authorization and a deployment review are complete.

### Feature-specific blockers / optional improvements

- `.env.example` uses loopback URLs for demand, quality, and price-forecast services. Vercel cannot reach the developer machine's `localhost`/`127.0.0.1`; use separately hosted service URLs or leave the corresponding feature unavailable.
- The Python demand and route services intentionally disable illustrative/demo outputs in production. A production demand forecast therefore needs an approved live provider/model; demo flags must not be enabled to make it appear operational. Current route calculations use the application logistics API; `ROUTE_OPTIMIZATION_SERVICE_URL` is not read by the current TypeScript application.
- The historical price service defaults to a Windows research path (`D:\AgriBridge-ML\data\features_v2\market_daily_prices.parquet`). `PRICE_FORECAST_HISTORICAL_PATH` and model-directory configuration allow path overrides, but suitable hosted data/artifacts and redistribution approval are not established.
- Public OSRM defaults are best-effort and have no SLA/live traffic; production traffic should use a managed or self-hosted routing endpoint. Configure a production map-tile provider and preserve its required attribution.
- The root `.env.local` is ignored by Git and was not read. No secret values were included in this report.

## 9. Deployment environment variable names

Names only are listed; this report contains no secret values.

### Vercel — required for core application routes

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` — server-only; never expose with a `NEXT_PUBLIC_` prefix.

### Vercel — optional, feature-dependent

- Market/AI: `AGMARKNET_API_KEY`, `GEMINI_API_KEY`.
- Demand service: `DEMAND_FORECASTING_SERVICE_URL`, `DEMAND_FORECASTING_SERVICE_TOKEN`.
- Quality service: `QUALITY_SERVICE_URL`, `QUALITY_SERVICE_TOKEN`.
- Price forecast service: `PRICE_FORECAST_SERVICE_URL`, `PRICE_FORECAST_SERVICE_TOKEN`.
- Routing/maps/geocoding: `OSRM_ROUTING_URL`, `NEXT_PUBLIC_MAP_TILE_URL`, `NEXT_PUBLIC_MAP_TILE_ATTRIBUTION`, `NOMINATIM_CONTACT_EMAIL`.
- Application compatibility/template values `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_APP_NAME` are not currently read by TypeScript source.
- `ROUTE_OPTIMIZATION_SERVICE_URL` is a template/standalone-service setting and is not read by the current TypeScript application.

### Production safety settings

- Keep `NEXT_PUBLIC_AGRIBRIDGE_ENABLE_DEMOS` unset or `false`. Demo/reset handlers also require non-production mode and authenticated admin identity.
- Keep `HISTORICAL_RESEARCH_PUBLIC_ACCESS` unset or `false` until the data's public use is authorized. `HISTORICAL_RESEARCH_LOCAL_DEMO` is development-only.
- Keep `AGMARKNET_ALLOW_HOSTED_WRITES`, `AGMARKNET_SYNC_ENABLED`, `SUPABASE_ALLOW_HOSTED_TESTING`, `RAG_MIGRATION_018_APPROVED`, and `RAG_ALLOW_HOSTED_INGESTION` disabled unless their separate owner-approved operational process explicitly requires them.
- `NODE_ENV` is supplied by Vercel's production runtime.

### Separately hosted Python processes

Common settings:

- `AGRIBRIDGE_ENVIRONMENT` — set to `production`.
- `AGRIBRIDGE_CORS_ORIGINS` — set to the exact approved application origin(s), not localhost.
- Keep `AGRIBRIDGE_ENABLE_DEMO_FORECASTS` and `AGRIBRIDGE_ENABLE_DEMO_SERVICES` disabled.

Service-specific settings:

- Demand: `DEMAND_FORECASTING_SERVICE_TOKEN`.
- Standalone route optimization: `ROUTE_OPTIMIZATION_SERVICE_TOKEN`.
- Vegetable quality: `QUALITY_SERVICE_TOKEN`, `QUALITY_MODEL_PATH`, `QUALITY_CONFIDENCE_THRESHOLD`, `QUALITY_IMAGE_SIZE`, `QUALITY_MAX_UPLOAD_BYTES`, `QUALITY_MAX_IMAGE_PIXELS`, `QUALITY_MAX_IMAGE_SIDE`.
- Price forecasting: `PRICE_FORECAST_SERVICE_TOKEN`, `PRICE_FORECAST_HISTORICAL_PATH`, `PRICE_FORECAST_MODEL_DIR`.

Where a Vercel proxy calls a Python service, configure the corresponding Vercel URL/token pair and the matching private token in the Python process. Never put service tokens in browser code.

## 10. Features requiring manual browser verification

- Login animation layout, animation timing, disclaimer readability, and English/Hindi/Marathi rendering; sign-in and registration behavior.
- Signed-out homepage live preview and signed-in preview suppression across farmer, buyer, and admin roles.
- Farmer/buyer profile location updates, browser geolocation permission/denial, address search, map pin selection, saved-coordinate reload, and buyer supplier matching.
- Product create/update/delete, availability and quantity display, image upload, quality-assessment UI, and verified-farmer restrictions.
- Physical verification evidence capture and admin review, dispatch gating, delivery/receipt transitions, role-specific order visibility, and immutable route/history snapshots.
- Production integrations for Supabase, Python service URLs/tokens, maps, routing, and any enabled external AI/market-price providers.

## 11. License and attribution findings

- No repository-root `LICENSE`, `COPYING`, or `NOTICE` file was found. No replacement license was created, and existing copyright notices were not removed.
- Map setup documents OpenStreetMap/CARTO attribution; preserve the attribution required by the configured tile provider.
- `knowledge-base/manifest.json` records that many source documents lack verified open licenses or require permission/attribution. Keep ingestion disabled until the documented source-specific permissions and reuse terms are approved.
- Historical research-data redistribution rights and price-unit compatibility remain unresolved. Preserve the artifacts, but do not expose or redistribute them without owner approval. Confirm the permission/provenance requirements for deployed model weights before public distribution.

## 12. Confirmation of preserved functionality

All Supabase migrations and RLS policies, regression tests, blockchain contracts/workers/deployment scripts/tests, GitHub workflows, Python services and manifests, trained weights, historical model artifacts/manifests, research evidence, environment templates, package manifests/lockfiles, application routes, and role-based authorization were preserved. No completed ML, YOLO, RAG, Market Insights, Harvest Intelligence, Demand Intelligence, blockchain contract, credential, or scheduler implementation was modified. The homepage correction is limited to preventing role-scoped inventory from being represented as a public preview; backend authorization remains unchanged.
