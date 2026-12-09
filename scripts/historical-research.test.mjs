import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { fileURLToPath } from 'node:url'
import { GET } from '../src/app/api/market-prices/historical/route.ts'
import {
  isHistoricalResearchAccessEnabled,
  isLocalHistoricalResearchDemoEnabled,
} from '../src/lib/market-prices/historical-research-access.ts'

async function get(path) {
  const response = await GET(new NextRequest(`http://localhost/api/market-prices/historical?${path}`))
  return { status: response.status, body: await response.json() }
}

async function withEnv(values, callback) {
  const original = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  Object.assign(process.env, values)
  try {
    return await callback()
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('historical API keeps its public-display authorization gate fail-closed', async () => {
  await withEnv({
    NODE_ENV: 'development',
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: '',
    HISTORICAL_RESEARCH_LOCAL_DEMO: '',
  }, async () => {
    const previousFetch = globalThis.fetch
    let upstreamCalls = 0
    globalThis.fetch = async () => {
      upstreamCalls += 1
      throw new Error('Restricted research request unexpectedly reached the service')
    }
    try {
      const response = await GET(new NextRequest('http://localhost/api/market-prices/historical?mode=series&commodity=Tomato', {
        headers: { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' },
      }))
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), { error: 'historical_research_restricted' })
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      assert.equal(upstreamCalls, 0)
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})

test('local historical research requires the explicit development flag and never works in production', async () => {
  await withEnv({
    NODE_ENV: 'development',
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: '',
    HISTORICAL_RESEARCH_LOCAL_DEMO: 'true',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: 'a'.repeat(64),
  }, async () => {
    assert.equal(isLocalHistoricalResearchDemoEnabled(), true)
    assert.equal(isHistoricalResearchAccessEnabled(), true)
    const previousFetch = globalThis.fetch
    globalThis.fetch = async () => Response.json({
      commodity: 'Tomato',
      district: 'Pune',
      market_key: 'market-a',
      count: 1,
      observations: [{
        commodity: 'Tomato',
        district: 'Pune',
        market_key: 'market-a',
        reporting_date: '2025-01-02',
        modal_price: 123,
        min_price: null,
        max_price: null,
        price_unit: 'historical_source_unit_unverified',
      }],
    })
    try {
      const allowed = await GET(new NextRequest('http://localhost/api/market-prices/historical?mode=observations&commodity=Tomato&district=Pune&market=market-a'))
      assert.equal(allowed.status, 200)
      assert.equal((await allowed.json()).observations[0].modal_price, 123)

      process.env.NODE_ENV = 'production'
      let upstreamCalls = 0
      globalThis.fetch = async () => {
        upstreamCalls += 1
        throw new Error('Production request should remain restricted')
      }
      const blocked = await GET(new NextRequest('http://localhost/api/market-prices/historical?mode=series&commodity=Tomato', {
        headers: { 'x-forwarded-for': '127.0.0.1' },
      }))
      assert.equal(blocked.status, 403)
      assert.equal(isLocalHistoricalResearchDemoEnabled(), false)
      assert.equal(upstreamCalls, 0)
      process.env.HISTORICAL_RESEARCH_PUBLIC_ACCESS = 'true'
      assert.equal(isHistoricalResearchAccessEnabled(), true)
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})

test('local development server binds only to loopback', async () => {
  const packageJson = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  assert.match(packageJson.scripts.dev, /--hostname 127\.0\.0\.1/)
})

test('historical API distinguishes unsupported commodities before upstream access', async () => {
  await withEnv({ HISTORICAL_RESEARCH_PUBLIC_ACCESS: 'true' }, async () => {
    const previousFetch = globalThis.fetch
    globalThis.fetch = async () => {
      throw new Error('Unsupported request unexpectedly reached the service')
    }
    try {
      const result = await get('mode=series&commodity=Capsicum')
      assert.equal(result.status, 422)
      assert.equal(result.body.error, 'unsupported_commodity')
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})

test('historical API distinguishes service authentication failure from connectivity', async () => {
  await withEnv({
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: 'true',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: 'a'.repeat(64),
  }, async () => {
    const previousFetch = globalThis.fetch
    globalThis.fetch = async () => Response.json({ detail: 'Service authentication required' }, { status: 401 })
    try {
      const result = await get('mode=series&commodity=Tomato')
      assert.equal(result.status, 503)
      assert.match(result.body.error, /authentication failed/i)

      globalThis.fetch = async () => {
        throw new TypeError('fetch failed')
      }
      const unavailable = await get('mode=series&commodity=Tomato')
      assert.equal(unavailable.status, 503)
      assert.match(unavailable.body.error, /unreachable/i)
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})

test('historical API preserves a successful empty observation result', async () => {
  await withEnv({
    HISTORICAL_RESEARCH_PUBLIC_ACCESS: 'true',
    PRICE_FORECAST_SERVICE_URL: 'http://127.0.0.1:8004',
    PRICE_FORECAST_SERVICE_TOKEN: 'a'.repeat(64),
  }, async () => {
    const previousFetch = globalThis.fetch
    globalThis.fetch = async () => Response.json({
      commodity: 'Tomato',
      district: 'Pune',
      market_key: 'pune',
      count: 0,
      observations: [],
    })
    try {
      const result = await get('mode=observations&commodity=Tomato&district=Pune&market=pune')
      assert.equal(result.status, 200)
      assert.deepEqual(result.body.observations, [])
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})
