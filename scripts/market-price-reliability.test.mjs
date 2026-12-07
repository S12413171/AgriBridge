import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getCachedPublicMarketPriceRead,
  PublicMarketPriceReadError,
  retryPublicMarketPriceRead,
} from '../src/lib/market-prices/public-read.ts'

const noWait = async () => {}

test('retries transient upstream failures with bounded exponential delays and recovers', async () => {
  let calls = 0
  let status = 503
  const delays = []
  const result = await retryPublicMarketPriceRead(async () => {
    calls += 1
    if (calls < 3) return { data: null, error: { code: '', message: 'upstream unavailable' } }
    status = 200
    return { data: [{ modal_price: 100 }], error: null }
  }, () => status, async delay => { delays.push(delay) })

  assert.equal(calls, 3)
  assert.deepEqual(delays, [100, 200])
  assert.equal(result.attempts, 3)
  assert.equal(result.retries, 2)
  assert.deepEqual(result.data, [{ modal_price: 100 }])
})

test('retries a transport timeout and identifies the failure category', async () => {
  let calls = 0
  const retryFailures = []
  const result = await retryPublicMarketPriceRead(async () => {
    calls += 1
    if (calls === 1) {
      const error = new Error('The operation timed out')
      error.name = 'TimeoutError'
      throw error
    }
    return { data: 'recovered', error: null }
  }, () => null, noWait, failure => retryFailures.push(failure))

  assert.equal(calls, 2)
  assert.equal(result.data, 'recovered')
  assert.equal(retryFailures[0].category, 'timeout')
  assert.equal(retryFailures[0].timedOut, true)
})

test('does not retry permanent authorization, permission, or validation errors', async () => {
  for (const [status, code, category] of [
    [401, '', 'authorization'],
    [403, '', 'permission'],
    [400, '22P02', 'validation'],
    [501, '', 'upstream_5xx'],
  ]) {
    let calls = 0
    await assert.rejects(
      retryPublicMarketPriceRead(async () => {
        calls += 1
        return { data: null, error: { code, message: 'rejected' } }
      }, () => status, noWait),
      error => error instanceof PublicMarketPriceReadError
        && error.category === category
        && error.retryable === false
        && error.attempts === 1,
    )
    assert.equal(calls, 1)
  }
})

test('serves a bounded stale successful response after transient failures and preserves its timestamp', async () => {
  let now = 1_000_000
  const key = `stale-fallback-${Math.random()}`
  const saved = await getCachedPublicMarketPriceRead(key, async () => ({
    observations: [{ reporting_date: '2026-12-06', last_synchronized_at: '2026-12-06T12:00:00Z' }],
  }), () => false, () => now)

  now += 31_000
  const stale = await getCachedPublicMarketPriceRead(key, async () => {
    throw new PublicMarketPriceReadError('upstream_5xx', 503, 3, false, true)
  }, error => error instanceof PublicMarketPriceReadError && error.retryable, () => now)

  assert.equal(saved.cacheStatus, 'miss')
  assert.equal(stale.cacheStatus, 'stale')
  assert.equal(stale.value.observations[0].last_synchronized_at, '2026-12-06T12:00:00Z')
  assert.equal(stale.ageMs, 31_000)
})

test('does not serve stale successful data after a permanent failure', async () => {
  let now = 2_000_000
  const key = `no-permanent-fallback-${Math.random()}`
  await getCachedPublicMarketPriceRead(key, async () => 'last-good', () => false, () => now)
  now += 31_000

  await assert.rejects(
    getCachedPublicMarketPriceRead(key, async () => {
      throw new PublicMarketPriceReadError('permission', 403, 1, false, false)
    }, error => error instanceof PublicMarketPriceReadError && error.retryable, () => now),
    error => error instanceof PublicMarketPriceReadError && error.category === 'permission',
  )
})

test('coalesces concurrent cache misses into one upstream read', async () => {
  const key = `deduplicated-${Math.random()}`
  let calls = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  const loader = async () => {
    calls += 1
    await pending
    return ['row']
  }

  const first = getCachedPublicMarketPriceRead(key, loader, () => false)
  const second = getCachedPublicMarketPriceRead(key, loader, () => false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  release()

  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.deepEqual(firstResult.value, ['row'])
  assert.deepEqual(secondResult.value, ['row'])
  assert.equal([firstResult.cacheStatus, secondResult.cacheStatus].includes('coalesced'), true)
})
