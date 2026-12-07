# ML-10G — Market Price API Reliability Report

## Outcome

Added bounded retries, in-process response caching, stale fallback for transient upstream failures, request coalescing, and safe diagnostics to `GET /api/market-prices`. No UI, database schema, hosted data, or model behavior was changed.

## Root cause and evidence

The original route returned HTTP 503 both when Supabase returned an RPC error and when the request threw. It logged only `error.code`; the observed empty code therefore did not distinguish an upstream HTTP error, a network failure, or a timeout. The Supabase client already had a five-second fetch timeout, but the route did not report whether it fired or capture the upstream HTTP status.

The owner-provided five attempts (four 200s and one 503) and the old `{ code: '' }` log are insufficient to establish the cause. The local endpoint remained successful during this work, so the intermittent failure could not be reproduced. A transient PostgREST/network failure or timeout remains plausible, but is **not confirmed**. New diagnostics record duration, a bounded error category, upstream status, timeout flag, and attempt count without logging error messages, credentials, or headers; future failures should identify which path is occurring.

## Corrections

- Retry up to three times for timeouts, network failures, 429, and retryable 500/502/503/504 responses, using 100 ms then 200 ms exponential delays. Other 5xx responses are not retried.
- Do not retry validation, authorization, permission, or other permanent failures.
- Capture the actual Supabase HTTP response status through the public-data client's fetch wrapper.
- Cache successful RPC results for 30 seconds in a bounded 64-entry per-process cache; coalesce concurrent reads with the same normalized filter key.
- On a transient failure, serve a successful cached response only when it is no more than five minutes old. The response exposes cache status, cache timestamp, and age; `last_synchronized_at` and each observation's reporting date remain unchanged. Current age/freshness labels are recalculated from those original dates.
- Stale fallback responses use `Cache-Control: no-store`; successful responses retain a 30-second shared-cache lifetime. Failed responses are never cached.
- Keep public access on the existing narrow anonymous RPC. No service-role key, permission change, migration, or hosted write was introduced.

## Local runtime measurements

The local server was available at `http://localhost:3000`.

| Probe | Result | Latency | Cache behavior |
|---|---:|---:|---|
| 20 sequential warm requests | 20/20 HTTP 200 | min 11 ms, median 16 ms, max 86 ms | 20 hits |
| 8 concurrent requests with the same uncached key | 8/8 HTTP 200 | min 743 ms, median 744 ms, max 746 ms | 1 miss, 7 coalesced |

A probe taken while the development server recompiled the edited route had one 8.17-second HTTP 200 outlier; it was excluded from the warm steady-state latency above. The live probes observed no retries or failures, so retry recovery and stale fallback were verified with deterministic regression tests rather than a live upstream outage.

## Files changed

- `src/app/api/market-prices/route.ts`
- `src/lib/market-prices/public-read.ts` (new)
- `src/lib/supabase/public-server.ts`
- `scripts/market-price-reliability.test.mjs` (new)
- `scripts/agmarknet.test.mjs`
- `package.json`

## Verification

- `npm run test:market-prices` — 32 passed, 0 failed. Includes transient retry/recovery, timeout classification, non-retryable permanent failures, timestamp-preserving stale fallback, and concurrent request coalescing.
- `npx tsc --noEmit` — passed.
- Targeted ESLint on modified TypeScript and test files — passed.
- `npm run build` — passed.
- Local request checks — 20 sequential plus 8 concurrent requests as measured above.

## Remaining limitations

- The original intermittent 503 was not reproduced, and its precise upstream cause remains unknown until new diagnostics capture a failing request.
- Cache and request coalescing are process-local. They do not coordinate across multiple serverless instances or survive process restarts.
- No live outage was induced against Supabase; retry and stale-fallback behavior is covered by deterministic tests.
