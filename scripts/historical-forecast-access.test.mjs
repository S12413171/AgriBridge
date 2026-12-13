import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { GET, POST } from '../src/app/api/market-prices/forecast/route.ts'
import {
  historicalUnavailableMessage,
  isHistoricalResearchRestricted,
  localizedHistoricalUnavailableMessage,
} from '../src/lib/market-prices/client-data.ts'

const source = relative => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
const token = 't'.repeat(64)

async function withEnv(values, callback) {
  const original = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await callback()
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function optionsRequest(district = 'Pune', marketKey = 'pune') {
  return new NextRequest(`http://localhost/api/market-prices/forecast?commodity=Tomato&district=${encodeURIComponent(district)}&market_key=${encodeURIComponent(marketKey)}`)
}

function postRequest(body) {
  return new NextRequest('http://localhost/api/market-prices/forecast', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.177' },
    body: JSON.stringify(body),
  })
}

async function withFetch(callback, run) {
  const previousFetch = globalThis.fetch
  globalThis.fetch = callback
  try {
    return await run()
  } finally {
    globalThis.fetch = previousFetch
  }
}

test('replay-options access is gated before cached or upstream responses can be read', async () => {
  await withEnv({
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: 'true',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: token,
  }, async () => {
    let upstreamCalls = 0
    await withFetch(async () => {
      upstreamCalls += 1
      return Response.json({ dates: ['2026-12-01'] })
    }, async () => {
      const allowed = await GET(optionsRequest('Local Demo District', 'local-demo-market'))
      assert.equal(allowed.status, 200)
      assert.deepEqual((await allowed.json()).dates, ['2026-12-01'])

      process.env.HISTORICAL_RESEARCH_PUBLIC_ACCESS = ''
      const restricted = await GET(optionsRequest())
      assert.equal(restricted.status, 403)
      assert.deepEqual(await restricted.json(), { error: 'historical_research_restricted' })
      assert.equal(restricted.headers.get('Cache-Control'), 'no-store')
      assert.equal(upstreamCalls, 1)
    })
  })
})

test('historical replay POST is rejected before the research service is called', async () => {
  await withEnv({ HISTORICAL_RESEARCH_PUBLIC_ACCESS: '', PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004', PRICE_FORECAST_SERVICE_TOKEN: token }, async () => {
    let upstreamCalls = 0
    await withFetch(async () => {
      upstreamCalls += 1
      throw new Error('Restricted replay unexpectedly reached the service')
    }, async () => {
      const response = await POST(postRequest({
        mode: 'historical_replay',
        commodity: 'Tomato',
        district: 'Pune',
        market_key: 'pune',
        method: 'experimental_ml',
        horizon_days: 1,
        forecast_origin: '2026-12-01',
      }))
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), { error: 'historical_research_restricted' })
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      assert.equal(upstreamCalls, 0)
    })
  })
})

test('local replay access is enabled only in development and production cannot reuse an options cache', async () => {
  await withEnv({
    NODE_ENV: 'development',
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: '',
    HISTORICAL_RESEARCH_LOCAL_DEMO: 'true',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: token,
  }, async () => {
    let upstreamCalls = 0
    await withFetch(async () => {
      upstreamCalls += 1
      return Response.json({ dates: ['2025-01-02'] })
    }, async () => {
      const allowed = await GET(optionsRequest())
      assert.equal(allowed.status, 200)
      assert.deepEqual((await allowed.json()).dates, ['2025-01-02'])

      process.env.NODE_ENV = 'production'
      const blocked = await GET(optionsRequest('Local Demo District', 'local-demo-market'))
      assert.equal(blocked.status, 403)
      assert.equal(blocked.headers.get('Cache-Control'), 'no-store')
      assert.equal(upstreamCalls, 1)
    })
  })
})

test('current persistence forecast remains available with historical research access disabled', async () => {
  const observation = {
    district: 'Pune',
    market_key: 'pune',
    commodity: 'Tomato',
    reporting_date: '2026-12-01',
    min_price: 100,
    max_price: 200,
    modal_price: 150,
    price_unit: 'unverified',
    variety: null,
    grade: null,
    last_synchronized_at: '2026-12-01T10:00:00Z',
  }
  await withEnv({
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: '',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: token,
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-public-anon-key',
  }, async () => {
    let forecastBody
    await withFetch(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.includes('/rest/v1/rpc/get_public_market_price_observations')) {
        return Response.json([observation])
      }
      if (url.endsWith('/forecast')) {
        forecastBody = JSON.parse(String(init?.body))
        return Response.json({
          status: 'available',
          predicted_price: 150,
          price_unit_status: 'unverified',
          forecast_origin: '2026-12-01',
          target_date: '2026-12-02',
        })
      }
      throw new Error(`Unexpected outbound request: ${url}`)
    }, async () => {
      const response = await POST(postRequest({
        mode: 'current',
        commodity: 'Tomato',
        district: 'Pune',
        market_key: 'pune',
        method: 'persistence',
        horizon_days: 1,
      }))
      assert.equal(response.status, 200)
      assert.equal((await response.json()).predicted_price, 150)
      assert.equal(forecastBody.mode, 'current')
      assert.equal(forecastBody.method, 'persistence')
      assert.equal(forecastBody.observations.length, 1)
    })
  })
})

test('unavailable historical data stays hidden while persistence forecasting remains visible', () => {
  const ui = source('../src/components/marketplace/market-price-intelligence.tsx')
  const translations = source('../src/contexts/LanguageContext.tsx')
  const service = source('../python-services/price-forecast/main.py')
  assert.match(ui, /isHistoricalResearchRestricted\(response\.status, error\)/)
  assert.match(ui, /setResearchControlsAvailable\(series\.length > 0\)/)
  assert.match(ui, /researchControlsAvailable && <section/)
  assert.match(ui, /researchControlsAvailable && replaySeriesState === 'ready'/)
  assert.match(ui, /researchControlsAvailable \? \(/)
  assert.match(ui, /persistence_only_notice/)
  assert.doesNotMatch(ui, /research_restricted_description/)
  assert.match(ui, /researchAccessRestricted \|\| replaySeriesState !== 'ready'/)
  assert.match(ui, /researchAccessRestricted \|\| replayState !== 'ready'/)
  assert.match(ui, /replayState === 'error' && replay && !researchAccessRestricted/)
  assert.match(ui, /replaySeriesState === 'error' && !researchAccessRestricted/)
  assert.match(ui, /targetActual: targetRow\?\.modal_price \?\? null/)
  assert.match(ui, /type="number"[\s\S]*dataKey="timestamp"/)
  assert.match(translations, /'insights\.price\.research_restricted_description':\s*\{ en:/)
  assert.match(translations, /'insights\.price\.persistence_only_notice':\s*\{ en:[^\n]*hi:[^\n]*mr:/)
  assert.match(translations, /'insights\.price\.current_ml_restricted':\s*\{ en:[^\n]*hi:[^\n]*mr:/)
  assert.match(service, /@app\.get\("\/replay-options", dependencies=\[Depends\(require_service_token\)\]\)/)
  assert.match(service, /@app\.get\("\/historical-series", dependencies=\[Depends\(require_service_token\)\]\)/)
  assert.match(service, /@app\.get\("\/historical-observations", dependencies=\[Depends\(require_service_token\)\]\)/)
  assert.match(service, /@app\.post\("\/forecast", dependencies=\[Depends\(require_service_token\)\]\)/)
})

test('the restriction code is translated as restricted rather than an upstream denial', () => {
  const error = { error: 'historical_research_restricted' }
  assert.equal(isHistoricalResearchRestricted(403, error), true)
  assert.equal(isHistoricalResearchRestricted(403, { error: 'other' }), false)
  assert.match(historicalUnavailableMessage(403, error), /restricted/i)
  assert.equal(localizedHistoricalUnavailableMessage(403, error, key => key), 'insights.price.research_restricted')
})
