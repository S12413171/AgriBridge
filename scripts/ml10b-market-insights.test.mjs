import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  canRequestPriceForecast,
  historicalUnavailableMessage,
  localizedHistoricalUnavailableMessage,
  parseMarketPriceListing,
  resolveMarketSelection,
  selectedMarketObservations,
} from '../src/lib/market-prices/client-data.ts'

const source = relative => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

// Deterministic fixture only; these values do not represent a hosted database read.
const fixture = {
  source: 'data.gov.in:test-fixture',
  observations: [
    { id: 1, source: 'fixture', commodity: 'Tomato', district: 'Pune', market: 'APMC Pune', market_key: 'pune', reporting_date: '2026-12-06', min_price: 600, max_price: 1400, modal_price: 1000, price_unit: 'unverified', variety: null, grade: null, last_synchronized_at: '2026-12-06T12:00:00Z' },
    { id: 2, source: 'fixture', commodity: 'Tomato', district: 'Nashik', market: 'Lasalgaon', market_key: 'lasalgaon', reporting_date: '2026-12-05', min_price: 500, max_price: 900, modal_price: 700, price_unit: 'unverified', variety: null, grade: null, last_synchronized_at: '2026-12-06T12:00:00Z' },
    { id: 3, source: 'fixture', commodity: 'Onion', district: 'Pune', market: 'APMC Pune', market_key: 'pune', reporting_date: '2026-12-06', min_price: 100, max_price: 200, modal_price: 150, price_unit: 'unverified', variety: null, grade: null, last_synchronized_at: '2026-12-06T12:00:00Z' },
  ],
  districts: ['Nashik', 'Pune'], markets: [], commodities: ['Onion', 'Tomato'], last_synchronized_at: '2026-12-06T12:00:00Z',
}

test('parses the actual top-level source and observations API contract', () => {
  assert.equal(parseMarketPriceListing(fixture).observations[0].modal_price, 1000)
  assert.equal(parseMarketPriceListing({ ...fixture, observations: [{ ...fixture.observations[0], modal_price: null }] }), null)
  assert.equal(parseMarketPriceListing({ ...fixture, observations: 'not-an-array' }), null)
})

test('keeps successful empty data distinct from invalid data and API errors', () => {
  assert.deepEqual(parseMarketPriceListing({ ...fixture, observations: [], commodities: [] }).observations, [])
  assert.equal(parseMarketPriceListing({ error: 'database unavailable' }), null)
})

test('public frontend loads without auth initialization and distinguishes retryable failures', () => {
  const ui = source('../src/components/marketplace/market-price-intelligence.tsx')
  assert.doesNotMatch(ui, /useAuth|authLoading|Sign in to view/)
  assert.match(ui, /credentials:\s*'same-origin'/)
  assert.match(ui, /response\.status === 429/)
  assert.match(ui, /if \(!response\.ok\)/)
  assert.match(ui, /observations\.length \? 'ready' : 'empty'/)
  assert.match(ui, /setReloadSequence\(value => value \+ 1\)/)
})

test('derives commodity and dependent district and market defaults, resetting invalid choices', () => {
  const defaultSelection = resolveMarketSelection(fixture, 'Tomato', '', '')
  assert.equal(defaultSelection.district, 'Nashik')
  assert.equal(defaultSelection.marketKey, 'lasalgaon')
  const selected = resolveMarketSelection(fixture, 'Tomato', 'Pune', 'unknown')
  assert.equal(selected.district, 'Pune')
  assert.equal(selected.marketKey, 'pune')
  assert.deepEqual(selectedMarketObservations(fixture, 'Onion', 'Pune', 'pune').map(row => row.modal_price), [150])
})

test('enables supported current modes and only valid historical experimental replay', () => {
  assert.equal(canRequestPriceForecast('Tomato', 'current', 'persistence', '', 0, false), true)
  assert.equal(canRequestPriceForecast('Tomato', 'current', 'experimental_ml', '', 0, false), true)
  assert.equal(canRequestPriceForecast('Tomato', 'historical_replay', 'experimental_ml', '2025-01-01', 1, false), true)
  assert.equal(canRequestPriceForecast('Tomato', 'historical_replay', 'persistence', '2025-01-01', 1, false), false)
  assert.equal(canRequestPriceForecast('Capsicum', 'current', 'persistence', '', 0, false), false)
  assert.equal(canRequestPriceForecast('Tomato', 'current', 'persistence', '', 0, true), false)
})

test('historical research errors distinguish access, service, and market-selection failures', () => {
  assert.match(historicalUnavailableMessage(403, { error: 'Historical research display is disabled pending authorization.' }), /restricted/i)
  assert.match(historicalUnavailableMessage(503, { error: 'Historical research service authentication failed.' }), /authentication failed/i)
  assert.match(historicalUnavailableMessage(503, { error: 'Historical research service is not configured.' }), /not configured/i)
  assert.match(historicalUnavailableMessage(504, { error: 'Historical service timed out.' }), /timed out/i)
  assert.match(historicalUnavailableMessage(422, { error: 'unsupported_commodity' }), /not available for this commodity/i)
  assert.match(historicalUnavailableMessage(422, { error: 'unsupported_market_series' }), /exact historical dataset series/i)
  assert.match(historicalUnavailableMessage(422, { error: 'ambiguous_market_identity' }), /ambiguous/i)
  assert.match(historicalUnavailableMessage(400, {}), /filters are not supported/i)
  assert.equal(localizedHistoricalUnavailableMessage(403, { error: 'Historical research display is disabled pending authorization.' }, key => key), 'insights.price.research_restricted')
  assert.equal(localizedHistoricalUnavailableMessage(422, { error: 'unsupported_market_series' }, key => key), 'insights.price.research_unsupported_market')
})

test('historical chart series use theme tokens and retain visible legend and point colors', () => {
  const ui = source('../src/components/marketplace/market-price-intelligence.tsx')
  const theme = source('../src/app/globals.css')
  for (const token of ['--chart-modal', '--chart-minimum', '--chart-maximum']) {
    assert.match(theme, new RegExp(`${token}: #[0-9a-f]{6}`))
    assert.match(ui, new RegExp(`var\\(${token}\\)`))
  }
  assert.doesNotMatch(ui, /dataKey="(?:modal|min|max)" name="(?:Modal|Minimum|Maximum)" stroke="#[0-9a-f]{6}"/i)
  assert.doesNotMatch(ui, /Research history is temporarily unavailable\./)
  assert.match(ui, /localizedHistoricalUnavailableMessage\(response\.status, error, t\)/)
})

test('public forecast proxy validates strict inputs and retrieves observations server-side', () => {
  const route = source('../src/app/api/market-prices/forecast/route.ts')
  assert.match(route, /checkPublicRateLimit\(request, 'forecast'\)/)
  assert.match(route, /\.strict\(\)/)
  assert.match(route, /z\.enum\(\['Tomato', 'Onion', 'Potato'\]\)/)
  assert.match(route, /z\.union\(\[z\.literal\(1\), z\.literal\(3\), z\.literal\(7\)\]\)/)
  assert.match(route, /rpc\('get_public_market_price_observations'/)
  assert.match(route, /p_limit: MAX_OBSERVATIONS/)
  assert.match(route, /observations\s*\}/)
  assert.match(route, /Authorization:\s*`Bearer \$\{serviceToken\}`/)
  assert.match(route, /setTimeout\(\(\) => controller\.abort\(\), 12_000\)/)
  assert.doesNotMatch(route, /getAuthenticatedIdentity/)
})

test('service source retains current ML coverage/unit gates and replay-only labeling', () => {
  const forecast = source('../python-services/price-forecast/forecasting.py')
  assert.match(forecast, /experimental_min_reporting_days/)
  assert.match(forecast, /price_unit_compatibility_unverified/)
  assert.match(forecast, /origin < date\(2024, 1, 1\)/)
  assert.match(forecast, /"is_current_forecast": False/)
})

test('all Market Insights tabs expose their functional feature modules', () => {
  const ui = source('../src/components/marketplace/market-insights.tsx')
  for (const tab of ['prices', 'harvest', 'demand']) assert.match(ui, new RegExp(`onClick=\\{\\(\\) => setActiveTab\\('${tab}'\\)\\}`))
  assert.match(ui, /HarvestEstimator/)
  assert.match(ui, /DemandIntelligence/)
  assert.doesNotMatch(ui, /Live field measurements are not connected|Demand intelligence is unavailable/)
})
