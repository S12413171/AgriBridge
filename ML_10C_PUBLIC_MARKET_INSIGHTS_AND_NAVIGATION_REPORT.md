# ML-10C Public Market Insights and Navigation Report

## Root causes identified

- The homepage redirected every authenticated user to a role dashboard from a client effect. That made public links and destinations reachable from the homepage appear to redirect to the buyer dashboard after sign-in. The homepage also rendered a blank workspace-opening state while auth loaded or a user was present.
- Market Insights still depended on the authenticated market-price endpoint. That contradicted the decision that government market information and forecasts are public, and meant signed-out visitors could not load observations.
- Migration 023 intentionally denies anonymous access to the market observations table and grants table reads only to authenticated users. Exposing the table to `anon` would have expanded access beyond the intended public fields.
- The shared public route and explicit farmer/buyer sidebar entry points did not exist. The marketplace dock's desktop breakpoint and wide set of controls caused crowding, while the mobile drawer was hidden at the same wide breakpoint.
- The existing Harvest Estimate and Demand Forecast tabs could suggest capabilities beyond the available data/models; the shared UI now keeps them selectable and explains their unavailable state.

## Implemented changes

- Added canonical public `/market-insights`, reusing the existing `MarketInsights` component. The marketplace retains the shared interface, and farmer/buyer sidebars link to the same canonical route. An authenticated visitor sees a role-aware return-to-dashboard action.
- Removed the homepage's authenticated-user redirect and blank authenticated/loading render. Existing private farmer/buyer layout role guards remain in place.
- Added public read-only market-price and forecast flows. The market-price UI no longer waits for auth initialization and keeps loading, empty, API failure, rate limit, and unavailable states distinct. Filters and defaults derive from returned observations and reset dependent selections.
- Added accessible tab semantics and keyboard navigation. Unsupported Harvest Estimate and Demand Forecast views remain explicit unavailable states; no synthetic results were introduced.
- Adjusted top navigation breakpoints and spacing. At narrower widths the existing accessible mobile drawer remains available; desktop controls switch to the dock at `2xl`.
- Updated the existing AGMARKNET read-route regression assertion to reflect the intentionally public, narrow-RPC contract.

## Public data architecture and security

Migration 023 remains unchanged in database policy: anonymous users still have no direct `SELECT` privilege on the observations table. New migration `supabase/migrations/024_public_market_price_read_rpc.sql` adds `get_public_market_price_observations`, a `SECURITY DEFINER` read function with an empty search path, bounded inputs/results, an explicit public-column projection, and execute permission only for `anon` and `authenticated`. It excludes raw source payloads and internal source identity. The SQL contract test is `supabase/tests/024_public_market_price_read_rpc_test.sql`.

Next.js uses a server-only Supabase client initialized with the public anon key; it never uses the service-role key for these reads. The market-price endpoint accepts only strict, bounded filters, caps history queries and response size, returns approved fields, caches successful responses briefly, and applies in-process rate limiting. There are no public synchronization/write operations.

The forecast proxy accepts only supported filters, methods, and horizons, caps and validates the request body, and obtains trusted observations server-side through the public RPC. It does not accept browser-submitted price rows or arbitrary upstream URLs. The FastAPI URL and bearer token are server-only, requests have timeouts/response bounds, forecast concurrency and per-process request rates are bounded, and FastAPI authentication remains required. Historical experimental ML replay stays separate from current forecasting. Persistence remains the selected supported default; existing current experimental-ML history/unit safeguards and unverified price-unit labeling remain unchanged.

The limiter is in-memory and per application process. Deployments with multiple instances should use a shared edge/platform limiter for aggregate enforcement. Migration 024 is prepared but **not applied**; until it is reviewed and applied by the owner, the public read/forecast UI will receive an explicit unavailable response from an environment that lacks the RPC.

## Routes

| Route | Access | Purpose |
| --- | --- | --- |
| `/` | Public, including signed-in sessions | Homepage remains a public destination |
| `/market-insights` | Public, all roles | Shared market prices, comparison, history, current forecasts, and historical replay controls |
| `/marketplace` | Existing public marketplace | Existing catalog with shared Market Insights section/link |
| `/api/market-prices` | Public read-only | Narrow government observation projection through RPC |
| `/api/market-prices/forecast` | Public app proxy | Validated forecast/replay requests; FastAPI remains token-protected |
| `/farmer/*`, `/buyer/*`, `/admin/*` | Existing role-protected pages | Private dashboards and portal features; role guards preserved |

## Files

- Public routes and data: `src/app/market-insights/page.tsx`, `src/app/api/market-prices/route.ts`, `src/app/api/market-prices/forecast/route.ts`, `src/lib/supabase/public-server.ts`, `src/lib/market-prices/public-access.ts`, `src/lib/market-prices/client-data.ts`.
- Shared UI/navigation: `src/components/marketplace/market-insights.tsx`, `src/components/marketplace/market-price-intelligence.tsx`, `src/app/page.tsx`, `src/components/shared/navbar.tsx`, `src/components/shared/animated-top-dock/AnimatedTopDock.tsx`, `src/components/shared/animated-top-dock/styles.css`, `src/app/farmer/layout.tsx`, `src/app/buyer/layout.tsx`.
- Database and tests: `supabase/migrations/024_public_market_price_read_rpc.sql`, `supabase/tests/024_public_market_price_read_rpc_test.sql`, `scripts/ml10c-public-access.test.mjs`, `scripts/ml10b-market-insights.test.mjs`, and the public-route assertion in `scripts/agmarknet.test.mjs`.

Other existing uncommitted workspace files were preserved. No commit, push, hosted database write, migration application, model/artifact changes, or unrelated feature changes were made as part of this completion.

## Verification results

- ML-10B and ML-10C focused tests: **13 passed** (`scripts/ml10b-market-insights.test.mjs`, `scripts/ml10c-public-access.test.mjs`).
- AGMARKNET and market-price CLI tests: **30 passed** (`scripts/agmarknet.test.mjs`, `scripts/market-price-cli.test.mjs`). Node's `os.userInfo()` was stubbed for the test process because the prior local runtime hit an `ENOMEM` in that call; the application code was not changed for the workaround.
- `npx tsc --noEmit`: passed.
- Targeted ESLint on changed UI, route, and layout files: passed.
- `npm run build`: passed. Build output included `/market-insights`, `/marketplace`, `/api/market-prices`, and `/api/market-prices/forecast`.
- SQL security contract test was added but not executed against a database. Migration 024 was not applied.
- No browser-driving session or browser automation package/executable was available in the workspace. Therefore viewport layout, signed-out/farmer/buyer browser navigation, and the Next.js-to-FastAPI flow were not claimed as browser-verified.

## Owner verification commands (PowerShell)

From the repository root:

```powershell
Set-Location D:\AgriBridge\AgriBridge
node --conditions=react-server --experimental-strip-types --test scripts/ml10b-market-insights.test.mjs scripts/ml10c-public-access.test.mjs
node --import "data:text/javascript,import os from 'node:os'; os.userInfo = () => ({ username: 'codex' })" --conditions=react-server --import tsx --test scripts/agmarknet.test.mjs scripts/market-price-cli.test.mjs
npx tsc --noEmit
npx eslint src/app/page.tsx src/app/market-insights/page.tsx src/app/api/market-prices/route.ts src/app/api/market-prices/forecast/route.ts src/components/marketplace/market-insights.tsx src/components/marketplace/market-price-intelligence.tsx src/components/shared/navbar.tsx src/components/shared/animated-top-dock/AnimatedTopDock.tsx src/app/farmer/layout.tsx src/app/buyer/layout.tsx
npm run build
npm run dev
```

After reviewing migration 024 and applying it through the owner's approved database process, check the public routes from a second PowerShell window:

```powershell
$market = Invoke-RestMethod 'http://localhost:3000/api/market-prices?mode=series&limit=500'
$market | Select-Object count, available, source, last_synchronized_at
$market.observations | Select-Object -First 3 commodity, district, market, reporting_date, min_price, max_price, modal_price, price_unit
```

Before the migration is applied, a 503 response is expected and should be shown as unavailable, not as an empty dataset. Afterward, verify in a browser at **360, 768, 1024, 1280, 1440, and 1920 px**: open `/` and `/market-insights` signed out; repeat while signed in as farmer and buyer; verify the logo, marketplace, farmer info, How It Works/About destinations and Market Insights remain public; verify only Dashboard opens the appropriate role dashboard; use each role sidebar link and the role-aware return action; change commodity, district, and market; check the actual prices, report date, source, freshness, comparison, and history; request Persistence horizons of 1/3/7 days; confirm experimental current ML remains gated and replay is labeled historical; and verify loading, empty, 429, RPC-pending 503, and service-unavailable messages separately.

## Remaining limitations

- The RPC migration must be reviewed and applied by the database owner before production anonymous reads/forecasts can succeed. The SQL test must then be run against the target schema.
- Per-process rate limits do not aggregate across deployment instances.
- Responsive behavior and the signed-in/signed-out browser flow still need the owner's browser session. Automated tests are focused contract and helper tests, not end-to-end route/browser tests.
