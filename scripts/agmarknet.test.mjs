import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { classifyAgmarknetError, classifyAgmarknetHttpStatus, deduplicateRecords, fetchCommodity, inspectRecord, normalizeCommodity, normalizeDistrict, normalizeMarketKey, normalizeRecord, observationFreshness, parseArrivalDate, rawCommodityNameFrequency, sourceIdentity } from '../src/lib/market-prices/agmarknet.ts'
import { runAgmarknetConnectivityDiagnostics } from '../src/lib/market-prices/connectivity-diagnostics.ts'
import { synchronizeMarketPrices } from '../src/lib/market-prices/sync.ts'
import { MarketPriceLeaseLostError, withMarketPriceLease } from '../src/lib/market-prices/lease.ts'
import { validateMarketPriceWriteTarget } from '../src/lib/market-prices/hosted-safety.ts'
import { SYNC_EXECUTION_TIMEOUT_MS } from '../src/lib/market-prices/sync.ts'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'

const sample = (overrides = {}) => ({ state: ' Maharashtra ', district: ' Nasik ', market: ' APMC Lasalgaon APMC ', commodity: ' tomato ', variety: '  Local   ', grade: 'FAQ', arrival_date: '06/12/2026', min_price: '1000', max_price: '2000', modal_price: '1500', ...overrides })

test('normalizes known district aliases and conservative APMC labels, preserving original values', () => {
  assert.equal(normalizeDistrict('  sholapur '), 'Solapur')
  assert.equal(normalizeMarketKey('APMC  Lasalgaon APMC'), 'lasalgaon')
  assert.notEqual(normalizeMarketKey('Lasalgaon Main'), normalizeMarketKey('Lasalgaon Sub Yard'))
  const row = normalizeRecord(sample())
  assert.equal(row.original_district, ' Nasik ')
  assert.equal(row.district, 'Nashik')
  assert.equal(row.commodity, 'Tomato')
  assert.equal(row.price_unit, 'unverified')
})

test('classifies commodity mismatch separately and preserves the configured Pointed Gourd alias source value', () => {
  const mismatch = inspectRecord(sample({ commodity: 'Capsicum' }), 'Tomato')
  assert.equal(mismatch.exclusionReason, 'commodity_mismatch')
  assert.equal(mismatch.excluded, true)
  const alias = inspectRecord(sample({ commodity: 'Pointed Gourd (Parval)' }), 'Pointed Gourd')
  assert.equal(alias.reason, null)
  assert.equal(alias.row.commodity, 'Pointed Gourd')
  assert.equal(alias.row.original_commodity, 'Pointed Gourd (Parval)')
  assert.equal(alias.row.source_payload.commodity, 'Pointed Gourd (Parval)')
  assert.equal(normalizeCommodity('Pointed gourd(Parval)'), 'Pointed Gourd')
  assert.equal(normalizeCommodity('Pointed Gourd ( Parval )'), 'Pointed Gourd')
  assert.equal(sourceIdentity(alias.row), sourceIdentity(normalizeRecord(sample({ commodity: 'Pointed gourd(Parval)' }))))
  assert.equal(inspectRecord(sample({ commodity: 'Karela' }), 'Bitter Gourd').reason, 'unsupported_commodity_alias')
  assert.equal(inspectRecord(sample({ commodity: 'Capsicum' }), 'Capsicum').row.commodity, 'Capsicum')
})

test('keeps Onion Green, Green Onion, Sweet Potato, Bottle Gourd, and Chilly Capsicum out of scope', () => {
  const pairs = [
    ['Onion', 'Onion Green'], ['Onion', 'Green Onion'], ['Potato', 'Sweet Potato'],
    ['Bitter Gourd', 'Bottle gourd'], ['Pointed Gourd', 'Bottle Gourd'], ['Capsicum', 'Chilly Capsicum'],
  ]
  for (const [requested, sourceName] of pairs) {
    const inspection = inspectRecord(sample({ commodity: sourceName }), requested)
    assert.equal(inspection.row, null, `${sourceName} must not map to ${requested}`)
    assert.equal(inspection.exclusionReason, 'excluded_other_commodity')
    assert.equal(inspection.excluded, true)
    const summary = deduplicateRecords([sample({ commodity: sourceName })], requested)
    assert.equal(summary.excluded, 1)
    assert.equal(summary.rejected, 0)
  }
  assert.equal(normalizeCommodity('Chilly Capsicum'), 'Chilly Capsicum')
  assert.equal(normalizeCommodity('Sweet Potato'), 'Sweet Potato')
  assert.equal(normalizeCommodity('Bottle gourd'), 'Bottle Gourd')
})

test('excludes Little gourd(Kundru) and parenthesis spacing variants without causing partial synchronization', async () => {
  const spellings = ['Little gourd(Kundru)', 'Little gourd (Kundru)', 'Little gourd ( Kundru )']
  for (const sourceName of spellings) {
    assert.equal(normalizeCommodity(sourceName), 'Little gourd(Kundru)')
    const inspected = inspectRecord(sample({ commodity: sourceName }), 'Bitter Gourd')
    assert.equal(inspected.row, null)
    assert.equal(inspected.excluded, true)
    assert.equal(inspected.exclusionReason, 'excluded_other_commodity')
    const summary = deduplicateRecords([sample({ commodity: sourceName })], 'Bitter Gourd')
    assert.equal(summary.excluded, 1)
    assert.equal(summary.rejected, 0)
  }
  const result = await synchronizeMarketPrices({
    dryRun: true, commodities: ['Pointed Gourd'],
    fetcher: async () => ({ records: spellings.map((commodity) => sample({ commodity })), pages: 1, total: 3, missingRecords: 0, truncated: false, error: null }),
  })
  assert.equal(result.results[0].accepted, 0)
  assert.equal(result.results[0].excluded_other_commodity, 3)
  assert.equal(result.results[0].rejected, 0)
  assert.equal(result.results[0].status, 'succeeded')
})

test('raw commodity frequency retains every exact source spelling rather than sampled estimates', () => {
  const rows = [
    sample({ commodity: 'Pointed gourd(Parval)' }), sample({ commodity: 'Pointed gourd(Parval)' }),
    sample({ commodity: 'Pointed Gourd (Parval)' }), sample({ commodity: 'Bottle gourd' }),
    sample({ commodity: 'Chilly Capsicum' }), { state: 'Maharashtra' },
  ]
  assert.deepEqual(rawCommodityNameFrequency(rows), {
    source_name_counts: [
      { source_name: 'Bottle gourd', count: 1 }, { source_name: 'Chilly Capsicum', count: 1 },
      { source_name: 'Pointed Gourd (Parval)', count: 1 }, { source_name: 'Pointed gourd(Parval)', count: 2 },
    ],
    missing_or_non_string_count: 1,
  })
})

test('diagnostics identify source validation categories without changing strict validation', () => {
  const cases = [
    [{ arrival_date: '2026-12-06' }, 'invalid_reporting_date'],
    [{ modal_price: '' }, 'invalid_or_missing_prices'],
    [{ min_price: 2100 }, 'incorrect_price_ordering'],
    [{ market: '' }, 'missing_market_identity'],
    [{ state: 'Gujarat' }, 'invalid_state_or_district'],
    [{ district: '' }, 'invalid_state_or_district'],
    [{ grade: 12 }, 'other_schema_validation'],
  ]
  for (const [overrides, reason] of cases) {
    const result = inspectRecord(sample(overrides))
    assert.equal(result.reason, reason)
    assert.equal(result.row, null)
  }
  assert.equal(normalizeRecord(sample({ min_price: 2100 })), null)
})

test('diagnostic summaries bound public samples and report commodity exclusions and source conflicts', () => {
  const rows = [
    sample({ commodity: 'Capsicum', api_key: 'must-not-be-in-sample' }),
    sample({ market: '' }),
    sample({ arrival_date: 'bad-date' }),
    sample({ modal_price: '1501' }),
    sample({ modal_price: '1502' }),
  ]
  const result = deduplicateRecords(rows, 'Tomato', 1)
  assert.equal(result.excluded, 1)
  assert.equal(result.exclusionCounts.commodity_mismatch, 1)
  assert.equal(result.reasonCounts.missing_market_identity, 1)
  assert.equal(result.reasonCounts.invalid_reporting_date, 1)
  assert.equal(result.reasonCounts.conflicting_source_identity, 2)
  assert.equal(result.rejected, 4)
  assert.equal(result.rejectedSamples.conflicting_source_identity.length, 1)
  assert.equal(JSON.stringify(result.rejectedSamples).includes('must-not-be-in-sample'), false)
})

test('diagnostic dry-run reports invalid rows separately from records for another commodity', async () => {
  const result = await synchronizeMarketPrices({
    dryRun: true,
    diagnostics: true,
    commodities: ['Tomato'],
    fetcher: async () => ({ records: [sample(), sample({ commodity: 'Capsicum' }), sample({ arrival_date: 'bad-date' })], pages: 1, total: 3, missingRecords: 0, truncated: false, error: null }),
  })
  const tomato = result.results[0]
  assert.equal(tomato.accepted, 1)
  assert.equal(tomato.excluded_other_commodity, 1)
  assert.equal(tomato.rejected, 1)
  assert.equal(tomato.diagnostics.exclusion_reason_counts.commodity_mismatch, 1)
  assert.equal(tomato.diagnostics.rejection_reason_counts.invalid_reporting_date, 1)
  assert.deepEqual(tomato.diagnostics.raw_commodity_name_frequency.source_name_counts, [
    { source_name: ' tomato ', count: 2 }, { source_name: 'Capsicum', count: 1 },
  ])
})

test('successful zero-match requests differ from API request failures and exclusions do not cause partial status', async () => {
  const noMatch = await synchronizeMarketPrices({
    dryRun: true, diagnostics: true, commodities: ['Onion'],
    fetcher: async () => ({ records: [sample({ commodity: 'Onion Green' })], pages: 1, total: 1, missingRecords: 0, truncated: false, error: null }),
  })
  assert.equal(noMatch.results[0].request_status, 'succeeded')
  assert.equal(noMatch.results[0].accepted, 0)
  assert.equal(noMatch.results[0].excluded_other_commodity, 1)
  assert.equal(noMatch.results[0].status, 'succeeded')
  const requestFailure = await synchronizeMarketPrices({ dryRun: true, commodities: ['Onion'], fetcher: async () => { throw new Error('request unavailable') } })
  assert.equal(requestFailure.results[0].request_status, 'failed')
  assert.equal(requestFailure.results[0].status, 'failed')
})

test('parses only valid day-first dates and rejects invalid ranges or prices', () => {
  assert.equal(parseArrivalDate('31/02/2026'), null)
  assert.equal(parseArrivalDate('6/12/2026'), '2026-12-06')
  assert.equal(normalizeRecord(sample({ modal_price: '0' })), null)
  assert.equal(normalizeRecord(sample({ min_price: 2100 })), null)
  assert.equal(normalizeRecord(sample({ arrival_date: '2026-12-06' })), null)
})

test('deduplicates source repeats and counts rejected records without merging market branches', () => {
  const result = deduplicateRecords([sample(), sample(), sample({ market: 'Lasalgaon Sub Yard' }), { bad: true }])
  assert.equal(result.rows.length, 2)
  assert.equal(result.duplicates, 1)
  assert.equal(result.rejected, 1)
})

test('rejects every conflicting duplicate identity without selecting a price winner', () => {
  const result = deduplicateRecords([sample(), sample({ modal_price: '1550' }), sample({ modal_price: '1550' }), sample({ market: 'Lasalgaon Sub Yard' }), sample({ variety: 'Other' }), sample({ grade: 'Grade B' })])
  assert.equal(result.rows.length, 3)
  assert.equal(result.conflicts, 3)
  assert.equal(result.rejected, 3)
  assert.equal(result.rows.some((row) => sourceIdentity(row) === sourceIdentity(normalizeRecord(sample()))), false)
  assert.equal(result.rows.some((row) => row.grade === 'Grade B'), true)
})

test('source identity is stable for price corrections and distinct for market, variety, and grade', () => {
  const base = normalizeRecord(sample())
  assert.equal(sourceIdentity(base), sourceIdentity(normalizeRecord(sample({ modal_price: '1550' }))))
  assert.notEqual(sourceIdentity(base), sourceIdentity(normalizeRecord(sample({ market: 'Lasalgaon Sub Yard' }))))
  assert.notEqual(sourceIdentity(base), sourceIdentity(normalizeRecord(sample({ variety: 'Other' }))))
  assert.notEqual(sourceIdentity(base), sourceIdentity(normalizeRecord(sample({ grade: 'Grade B' }))))
  assert.notEqual(sourceIdentity(base), sourceIdentity(normalizeRecord(sample({ market: 'apmc lasalgaon apmc' }))))
})

test('paginates with a bound and retries transient errors', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  let calls = 0
  const fetchImpl = async (input) => {
    calls++
    const url = new URL(input)
    if (calls === 1) return new Response('', { status: 503 })
    const offset = Number(url.searchParams.get('offset'))
    const records = offset === 0 ? [sample(), sample({ market: 'Pune' })] : [sample({ market: 'Nashik' })]
    return Response.json({ records, total: 3 })
  }
  const result = await fetchCommodity('Tomato', { fetchImpl, pageSize: 2, maxPages: 2 })
  assert.equal(result.records.length, 3)
  assert.equal(result.pages, 2)
  assert.equal(calls, 3)
})

test('marks a page sequence incomplete when a later request fails', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  let calls = 0
  const result = await fetchCommodity('Tomato', { fetchImpl: async () => {
    calls++
    if (calls === 1) return Response.json({ records: [sample(), sample({ market: 'Pune' })], total: 4 })
    return new Response('', { status: 503 })
  }, pageSize: 2, maxPages: 3 })
  assert.equal(result.records.length, 2)
  assert.equal(result.missingRecords, 2)
  assert.equal(result.truncated, true)
  assert.match(result.error, /request failed/)
})

test('classifies nested DNS, timeout, TLS, and connection errors without exposing cause messages', () => {
  const nested = new Error('Fetch failed for https://user:password@example.test/?api-key=secret', {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.data.gov.in?api-key=secret'), { code: 'ENOTFOUND' }),
  })
  assert.equal(classifyAgmarknetError(nested), 'dns_resolution_failure')
  assert.equal(classifyAgmarknetError(Object.assign(new Error('timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' })), 'connection_timeout')
  assert.equal(classifyAgmarknetError(Object.assign(new Error('timeout'), { code: 'UND_ERR_BODY_TIMEOUT' }), 'response'), 'response_timeout')
  const responseTimeout = new Error('request aborted')
  responseTimeout.name = 'TimeoutError'
  assert.equal(classifyAgmarknetError(responseTimeout, 'response'), 'response_timeout')
  assert.equal(classifyAgmarknetError(Object.assign(new Error('certificate failed'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })), 'tls_failure')
  assert.equal(classifyAgmarknetError(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })), 'connection_reset_or_refused')
  assert.equal(classifyAgmarknetHttpStatus(403), 'http_forbidden')
  assert.equal(classifyAgmarknetHttpStatus(429), 'http_rate_limited')
  assert.equal(classifyAgmarknetHttpStatus(503), 'http_server_error')
  assert.equal(classifyAgmarknetHttpStatus(404), 'http_status_failure')
})

test('sanitizes transport errors that contain the authenticated request URL', async () => {
  const apiKey = 'do-not-print-agmarknet-key'
  process.env.AGMARKNET_API_KEY = apiKey
  await assert.rejects(fetchCommodity('Tomato', {
    fetchImpl: async (input) => { throw new Error(`Request failed for ${input.href}`) },
  }), error => {
    assert.equal(error.category, 'network_error')
    assert.doesNotMatch(error.message, new RegExp(apiKey))
    assert.doesNotMatch(error.message, /api-key|https?:\/\//i)
    return true
  })
  const report = await synchronizeMarketPrices({
    dryRun: true,
    commodities: ['Tomato'],
    fetcher: () => fetchCommodity('Tomato', { fetchImpl: async (input) => { throw new Error(`Request failed for ${input.href}`) } }),
  })
  assert.equal(report.results[0].request_error_category, 'network_error')
  assert.doesNotMatch(report.results[0].error, new RegExp(apiKey))
})

test('reports invalid JSON and invalid response shapes with distinct categories', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  await assert.rejects(fetchCommodity('Tomato', { fetchImpl: async () => new Response('{invalid') }), error => error.category === 'invalid_json')
  await assert.rejects(fetchCommodity('Tomato', { fetchImpl: async () => Response.json({ records: 'not-an-array' }) }), error => error.category === 'invalid_response')
})

test('manual cloud diagnostics probe the API only and remain read-only', async () => {
  const operations = []
  const report = await runAgmarknetConnectivityDiagnostics('diagnostic-key', {
    lookup: async hostname => {
      operations.push(`dns:${hostname}`)
      return [{ address: '192.0.2.1', family: 4 }, { address: '2001:db8::1', family: 6 }]
    },
    probeTls: async (_hostname, family) => { operations.push(`tls:${family}`) },
    fetchImpl: async (input, init) => {
      operations.push('api')
      assert.equal(init.method, 'GET')
      const requestUrl = new URL(input)
      assert.equal(requestUrl.searchParams.get('api-key'), 'diagnostic-key')
      assert.equal(requestUrl.searchParams.get('limit'), '1')
      return Response.json({ records: [], total: 0 })
    },
  })
  const workflow = await readFile(new URL('../.github/workflows/agmarknet-connectivity-diagnostics.yml', import.meta.url), 'utf8')
  assert.equal(report.successful, true)
  assert.equal(report.api_request.status, 200)
  assert.equal(report.api_request.valid_response, true)
  assert.deepEqual(operations.map(value => value.split(':')[0]), ['dns', 'tls', 'tls', 'api'])
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /matrix:[\s\S]*node-version: \[22, 24\]/)
  assert.match(workflow, /permissions:\s+contents: read/)
  assert.match(workflow, /timeout-minutes: 3/)
  assert.match(workflow, /actions\/checkout@v7/)
  assert.match(workflow, /actions\/setup-node@v7/)
  assert.match(workflow, /secrets\.AGMARKNET_API_KEY/)
  assert.doesNotMatch(workflow, /SUPABASE|AGMARKNET_SYNC_ENABLED|AGMARKNET_ALLOW_HOSTED_WRITES|market-prices:sync/)
})

test('does not report complete diagnostics when direct DNS fails even if the API request works', async () => {
  const report = await runAgmarknetConnectivityDiagnostics('diagnostic-key', {
    lookup: async () => { throw Object.assign(new Error('resolver detail'), { code: 'EAI_AGAIN' }) },
    probeTls: async () => { assert.fail('TLS probes require resolved addresses') },
    fetchImpl: async () => Response.json({ records: [], total: 0 }),
  })
  assert.equal(report.api_successful, true)
  assert.equal(report.dns.category, 'dns_resolution_failure')
  assert.equal(report.successful, false)
})

test('request and synchronization deadlines are bounded below the workflow timeout', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  let calls = 0
  await assert.rejects(fetchCommodity('Tomato', { deadlineAt: Date.now() - 1, fetchImpl: async () => { calls++; return Response.json({ records: [] }) } }), /deadline/)
  assert.equal(calls, 0)
  assert.equal(SYNC_EXECUTION_TIMEOUT_MS, 4 * 60 * 60 * 1000)
  const syncSource = await readFile(new URL('../src/lib/market-prices/sync.ts', import.meta.url), 'utf8')
  assert.match(syncSource, /AbortSignal\.timeout\(20000\)/)
  const workflow = await readFile(new URL('../.github/workflows/agmarknet-sync.yml', import.meta.url), 'utf8')
  assert.match(workflow, /timeout-minutes: 270/)
})

test('hosted workflow is disabled by default, least-privilege, manually gated, and non-overlapping', async () => {
  const workflow = await readFile(new URL('../.github/workflows/agmarknet-sync.yml', import.meta.url), 'utf8')
  assert.match(workflow, /cron: '0 \*\/4 \* \* \*'/)
  assert.match(workflow, /workflow_dispatch:[\s\S]*confirm_hosted_writes:[\s\S]*type: boolean[\s\S]*default: false/)
  assert.match(workflow, /vars\.AGMARKNET_SYNC_ENABLED == 'true'/)
  assert.match(workflow, /vars\.AGMARKNET_ALLOW_HOSTED_WRITES == 'true'/)
  assert.match(workflow, /inputs\.confirm_hosted_writes == true/)
  assert.match(workflow, /group: agmarknet-market-price-sync[\s\S]*cancel-in-progress: false/)
  assert.match(workflow, /permissions:\s+contents: read/)
  assert.match(workflow, /npm run market-prices:check-target/)
  assert.match(workflow, /npm run market-prices:sync/)
  assert.match(workflow, /AGMARKNET_API_KEY: \$\{\{ secrets\.AGMARKNET_API_KEY \}\}/)
  assert.match(workflow, /SUPABASE_SERVICE_ROLE_KEY: \$\{\{ secrets\.SUPABASE_SERVICE_ROLE_KEY \}\}/)
  assert.doesNotMatch(workflow, /(?:AGMARKNET_API_KEY|SUPABASE_SERVICE_ROLE_KEY):\s*['"][^$]/)
})

test('flags inconsistent API totals instead of reporting complete pagination', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  const result = await fetchCommodity('Tomato', { fetchImpl: async () => Response.json({ records: [sample()], total: 0 }), pageSize: 2 })
  assert.equal(result.truncated, true)
  assert.match(result.error, /smaller than the returned/)
})

test('empty responses are successful and API outages are reported without deletions', async () => {
  process.env.AGMARKNET_API_KEY = 'unit-test-key'
  const empty = await fetchCommodity('Tomato', { fetchImpl: async () => Response.json({ records: [] }), pageSize: 2 })
  assert.equal(empty.records.length, 0)
  const result = await synchronizeMarketPrices({ dryRun: true, commodities: ['Tomato', 'Onion'], fetcher: async (commodity) => {
    if (commodity === 'Tomato') throw new Error('network unavailable')
    return { records: [], pages: 1, truncated: false }
  } })
  assert.match(result.results[0].error, /network unavailable/)
  assert.equal(result.results[1].error, null)
})

test('failed, empty, partial and conflicting sync results receive accurate statuses', async () => {
  const finalized = []
  const store = {
    acquire: async () => true, renew: async () => true, release: async () => true,
    createRun: async (_owner, commodity) => commodity,
    ingest: async () => ({ inserted: 0, updated: 0, unchanged: 0 }),
    finalize: async (_owner, id, status, summary, error) => finalized.push({ id, status, summary, error }),
  }
  const failed = await synchronizeMarketPrices({ store, commodities: ['Tomato'], fetcher: async () => { throw new Error('request failed') } })
  assert.equal(failed.results[0].status, 'failed')
  assert.equal(finalized.at(-1).status, 'failed')
  const empty = await synchronizeMarketPrices({ store, commodities: ['Tomato'], fetcher: async () => ({ records: [], pages: 1, total: 0, missingRecords: 0, truncated: false, error: null }) })
  assert.equal(empty.results[0].status, 'succeeded')
  const conflict = await synchronizeMarketPrices({ store, commodities: ['Tomato'], fetcher: async () => ({ records: [sample(), sample({ modal_price: '1510' })], pages: 1, total: 2, missingRecords: 0, truncated: false, error: null }) })
  assert.equal(conflict.results[0].status, 'partial')
  assert.equal(conflict.results[0].accepted, 0)
  const incomplete = await synchronizeMarketPrices({ store, commodities: ['Tomato'], fetcher: async () => ({ records: [sample()], pages: 1, total: 3, missingRecords: 2, truncated: true, error: null }) })
  assert.equal(incomplete.results[0].status, 'partial')
  assert.equal(incomplete.results[0].missing, 2)
})

test('same-day corrections upsert while new reporting dates insert and preserve prior observations', async () => {
  const saved = new Map(), store = {
    acquire: async () => true, renew: async () => true, release: async () => true,
    createRun: async () => 'run', finalize: async () => {},
    ingest: async (_owner, rows) => {
      let inserted = 0, updated = 0, unchanged = 0
      for (const row of rows) {
        const current = saved.get(row.source_identity)
        if (!current) { inserted++; saved.set(row.source_identity, row) }
        else if (current.modal_price !== row.modal_price) { updated++; saved.set(row.source_identity, row) }
        else unchanged++
      }
      return { inserted, updated, unchanged }
    },
  }
  const run = (price, arrivalDate = '06/12/2026') => synchronizeMarketPrices({ store, commodities: ['Tomato'], fetcher: async () => ({ records: [sample({ modal_price: String(price), arrival_date: arrivalDate })], pages: 1, total: 1, missingRecords: 0, truncated: false, error: null }) })
  assert.equal((await run(1500)).results[0].inserted, 1)
  const correction = (await run(1550)).results[0]
  assert.equal(correction.inserted, 0)
  assert.equal(correction.updated, 1)
  assert.equal((await run(1550)).results[0].unchanged, 1)
  const nextDay = (await run(1525, '07/12/2026')).results[0]
  assert.equal(nextDay.inserted, 1)
  assert.equal(saved.size, 2)
  assert.deepEqual([...saved.values()].map(({ reporting_date }) => reporting_date).sort(), ['2026-12-06', '2026-12-07'])
})

test('database lease rejects concurrent owners and permits recovery after expiry', async () => {
  let now = 1000, current = null
  const lease = {
    acquire: async (owner, ttl) => {
      if (current && current.expires > now) return false
      current = { owner, expires: now + ttl * 1000 }; return true
    },
    renew: async (owner, ttl) => { if (!current || current.owner !== owner || current.expires <= now) return false; current.expires = now + ttl * 1000; return true },
    release: async (owner) => { if (!current || current.owner !== owner) return false; current = null; return true },
  }
  let begin; const started = new Promise((resolve) => { begin = resolve })
  let finish; const hold = new Promise((resolve) => { finish = resolve })
  const first = withMarketPriceLease(lease, 'owner-a', async () => { begin(); await hold }, { ttlSeconds: 30, heartbeatMs: 100000 })
  await started
  await assert.rejects(withMarketPriceLease(lease, 'owner-b', async () => {}, { ttlSeconds: 30 }), /currently owns/)
  assert.equal(await lease.renew('owner-b', 30), false)
  assert.equal(await lease.release('owner-b'), false)
  finish(); await first
  assert.equal(current, null)
  assert.equal(await lease.acquire('owner-crashed', 30), true)
  now += 30001
  assert.equal(await lease.acquire('owner-recovery', 30), true)
  assert.equal(current.owner, 'owner-recovery')
})

test('lost lease prevents completion and manual dry-run never invokes storage or hosted safety', async () => {
  const { acquire, renew, release } = { acquire: async () => true, renew: async () => false, release: async () => true }
  await assert.rejects(withMarketPriceLease({ acquire, renew, release }, 'owner', async (assertOwned) => {
    await new Promise((resolve) => setTimeout(resolve, 15)); assertOwned()
  }, { heartbeatMs: 2, ttlSeconds: 30 }), MarketPriceLeaseLostError)
  const calls = { writes: 0 }
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'not-a-valid-url'
  const dry = await synchronizeMarketPrices({ dryRun: true, store: { acquire: async () => { calls.writes++; return true } }, commodities: ['Tomato'], fetcher: async () => ({ records: [], pages: 1, total: 0, missingRecords: 0, truncated: false, error: null }) })
  process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl
  assert.equal(dry.results[0].status, 'succeeded')
  assert.equal(calls.writes, 0)
})

test('hosted write guard requires explicit authorization and exact project reference', () => {
  const base = { NEXT_PUBLIC_SUPABASE_URL: 'https://projectref123.supabase.co', SUPABASE_EXPECTED_PROJECT_REF: 'projectref123', AGMARKNET_ALLOW_HOSTED_WRITES: 'true' }
  assert.deepEqual(validateMarketPriceWriteTarget(base), { local: false, projectRef: 'projectref123' })
  assert.throws(() => validateMarketPriceWriteTarget({ ...base, SUPABASE_EXPECTED_PROJECT_REF: 'wrongproject' }), /does not match/)
  assert.throws(() => validateMarketPriceWriteTarget({ ...base, AGMARKNET_ALLOW_HOSTED_WRITES: 'false' }), /disabled/)
  assert.throws(() => validateMarketPriceWriteTarget({ ...base, NEXT_PUBLIC_SUPABASE_URL: 'http://projectref123.supabase.co' }), /HTTPS/)
  assert.deepEqual(validateMarketPriceWriteTarget({ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }), { local: true, projectRef: null })
})

test('freshness distinguishes latest available data from records reported today', () => {
  assert.equal(observationFreshness('2026-12-06', '2026-12-06'), 'reported_today')
  assert.equal(observationFreshness('2026-12-05', '2026-12-06'), 'recent_report')
  assert.equal(observationFreshness('2026-12-01', '2026-12-06'), 'stale_report')
})

test('read endpoint is public through the narrow RPC and has bounded filters', async () => {
  const route = await readFile(new URL('../src/app/api/market-prices/route.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(route, /getAuthenticatedIdentity|SUPABASE_SERVICE_ROLE_KEY/)
  assert.match(route, /rpc\('get_public_market_price_observations'/)
  assert.match(route, /limit: z\.coerce\.number\(\)\.int\(\)\.min\(1\)\.max\(500\)/)
  assert.match(route, /public, s-maxage=30/)
  assert.match(route, /checkPublicRateLimit\(request, 'read'\)/)
})

test('migration denies direct writes, limits sync functions to service_role, and recovers interrupted runs', async () => {
  const migration = await readFile(new URL('../supabase/migrations/023_agmarknet_market_price_observations.sql', import.meta.url), 'utf8')
  assert.match(migration, /REVOKE ALL ON public\.agricultural_market_price_observations FROM PUBLIC, anon, authenticated, service_role/)
  assert.match(migration, /REVOKE ALL ON public\.market_price_sync_lease FROM PUBLIC, anon, authenticated, service_role/)
  assert.match(migration, /GRANT SELECT ON public\.agricultural_market_price_observations TO authenticated/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.ingest_market_price_observations\(UUID, JSONB\) TO service_role/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_market_price_sync_run\(UUID, TEXT\) TO service_role/)
  assert.doesNotMatch(migration, /GRANT (?:INSERT|UPDATE).*market_price_sync_runs TO service_role/)
  assert.match(migration, /release_market_price_sync_lease[\s\S]*SELECT owner_id INTO v_owner[\s\S]*FOR UPDATE[\s\S]*UPDATE public\.market_price_sync_runs/)
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.(?:acquire|renew|release|finalize|ingest)_market_price_sync_[^;]* TO authenticated/)
  assert.match(migration, /pg_advisory_xact_lock/)
  assert.match(migration, /status = 'failed'.*Previous synchronization lease expired/s)
  assert.match(migration, /released before finalizing this run/)
  assert.match(migration, /MARKET_PRICE_LEASE_LOST/)
  assert.match(migration, /ON CONFLICT \(source_identity\) DO UPDATE/)
  assert.match(migration, /reporting_date DATE NOT NULL/)
  assert.match(migration, /ingested_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/)
  assert.match(migration, /last_synchronized_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/)
  assert.match(migration, /SET status = 'failed'.*Previous synchronization lease expired/s)
  assert.doesNotMatch(migration, /DELETE FROM public\.agricultural_market_price_observations/)
  assert.match(migration, /CHECK \(price_unit = 'unverified'\)/)
  const syncSource = await readFile(new URL('../src/lib/market-prices/sync.ts', import.meta.url), 'utf8')
  assert.match(syncSource, /call\('create_market_price_sync_run'/)
  assert.doesNotMatch(syncSource, /from\('market_price_sync_runs'\)\.insert/)
})
