import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { GET } from '../src/app/api/market-prices/historical/route.ts'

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
  await withEnv({ HISTORICAL_RESEARCH_PUBLIC_ACCESS: '' }, async () => {
    const previousFetch = globalThis.fetch
    let upstreamCalls = 0
    globalThis.fetch = async () => {
      upstreamCalls += 1
      throw new Error('Restricted research request unexpectedly reached the service')
    }
    try {
      const response = await GET(new NextRequest('http://localhost/api/market-prices/historical?mode=series&commodity=Tomato'))
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), { error: 'historical_research_restricted' })
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      assert.equal(upstreamCalls, 0)
    } finally {
      globalThis.fetch = previousFetch
    }
  })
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
