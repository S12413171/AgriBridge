import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { acquireForecastSlot, checkPublicRateLimit } from '../src/lib/market-prices/public-access.ts'

const source = relative => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

test('public read endpoint uses the narrow RPC, bounded filters, cache and rate limit', () => {
  const route = source('../src/app/api/market-prices/route.ts')
  assert.match(route, /checkPublicRateLimit\(request, 'read'\)/)
  assert.match(route, /\.strict\(\)/)
  assert.match(route, /rpc\('get_public_market_price_observations'/)
  assert.match(route, /Math\.min\(input\.limit, 180\)/)
  assert.match(route, /public, s-maxage=30/)
  assert.doesNotMatch(route, /getAuthenticatedIdentity|SUPABASE_SERVICE_ROLE_KEY|source_payload/)
})

test('public market RPC is limited to a field projection and does not grant anon table access', () => {
  const migration = source('../supabase/migrations/024_public_market_price_read_rpc.sql')
  assert.match(migration, /SECURITY DEFINER/)
  assert.match(migration, /SET search_path = ''/)
  assert.match(migration, /REVOKE ALL ON FUNCTION/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO anon, authenticated/)
  assert.doesNotMatch(migration, /GRANT SELECT ON TABLE|source_payload|source_identity|original_state/)
})

test('read rate limits return 429 with Retry-After and forecast concurrency is bounded', () => {
  let response
  for (let i = 0; i < 121; i += 1) response = checkPublicRateLimit(new Request('http://local/api', { headers: { 'x-real-ip': '192.0.2.18' } }), 'read')
  assert.equal(response.status, 429)
  assert.ok(Number(response.headers.get('Retry-After')) >= 1)
  const releases = Array.from({ length: 6 }, () => acquireForecastSlot())
  assert.ok(releases.every(Boolean))
  assert.equal(acquireForecastSlot(), null)
  releases.forEach(release => release())
  const release = acquireForecastSlot()
  assert.equal(typeof release, 'function')
  release()
})

test('public forecasting removes app login but keeps strict inputs, server observations, service token and limits', () => {
  const route = source('../src/app/api/market-prices/forecast/route.ts')
  assert.match(route, /checkPublicRateLimit\(request, 'forecast'\)/)
  assert.match(route, /acquireForecastSlot\(\)/)
  assert.match(route, /\.strict\(\)/)
  assert.match(route, /rpc\('get_public_market_price_observations'/)
  assert.match(route, /Authorization:\s*`Bearer \$\{serviceToken\}`/)
  assert.match(route, /MAX_RESPONSE_BYTES/)
  assert.doesNotMatch(route, /getAuthenticatedIdentity|observations: z\.array/)
})

test('public home and shared insight route do not role-redirect; both portals link to the same page', () => {
  const home = source('../src/app/page.tsx')
  const publicPage = source('../src/app/market-insights/page.tsx')
  const buyer = source('../src/app/buyer/layout.tsx')
  const farmer = source('../src/app/farmer/layout.tsx')
  assert.doesNotMatch(home, /roleDashboardPath|router\.replace/)
  assert.match(publicPage, /<MarketInsights showDashboardReturn/)
  assert.match(buyer, /href: '\/market-insights'/)
  assert.match(farmer, /href: '\/market-insights'/)
})
