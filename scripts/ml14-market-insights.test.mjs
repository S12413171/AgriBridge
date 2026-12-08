import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { calculateHarvestEstimate } from '../src/lib/market-insights/harvest.ts'
import { calculateDemandBaseline, parseMarketDemandReport } from '../src/lib/market-insights/demand.ts'
import { marketDemandWindow } from '../src/lib/market-insights/demand-window.ts'
import { marketHistoryRange, selectMarketHistory } from '../src/lib/market-prices/client-data.ts'
import { deduplicateRecords, normalizeRecord, sourceIdentity } from '../src/lib/market-prices/agmarknet.ts'

const source = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const harvestInput = {
  crop: 'Tomato',
  variety: 'Roma',
  area: 2,
  areaUnit: 'hectare',
  sowingDate: '2026-01-01',
  harvestMethod: 'duration',
  expectedDurationDays: 90,
  yieldAmount: 1000,
  yieldUnit: 'kg/acre',
  cropLossPercent: 20,
  sellingPricePerKg: 12,
}

test('government history ranges are calendar-day bounded and match exact market series identity', () => {
  assert.deepEqual(marketHistoryRange('2026-03-01', 7), { from: '2026-02-23', to: '2026-03-01' })
  assert.equal(marketHistoryRange('2026-02-30', 30), null)
  const rows = [
    { commodity: 'Tomato', district: 'Pune', market_key: 'pune', variety: 'Roma', grade: 'A', reporting_date: '2026-02-28', id: 1 },
    { commodity: 'Tomato', district: 'Pune', market_key: 'pune', variety: 'Roma', grade: 'A', reporting_date: '2026-03-01', id: 2 },
    { commodity: 'Tomato', district: 'Pune', market_key: 'pune', variety: 'Hybrid', grade: 'A', reporting_date: '2026-03-01', id: 3 },
    { commodity: 'Tomato', district: 'Pune', market_key: 'pune', variety: 'Roma', grade: 'B', reporting_date: '2026-03-01', id: 4 },
    { commodity: 'Onion', district: 'Pune', market_key: 'pune', variety: 'Roma', grade: 'A', reporting_date: '2026-03-01', id: 5 },
  ]
  const selected = selectMarketHistory(rows, {
    commodity: 'Tomato', district: 'Pune', market_key: 'pune', variety: 'Roma', grade: 'A',
  }, '2026-02-23', '2026-03-01')
  assert.deepEqual(selected.map(row => row.id), [1, 2])
})

test('successful sync identities retain distinct historical reporting days and deduplicate only repeats', () => {
  const record = day => ({
    state: 'Maharashtra', district: 'Pune', market: 'APMC Pune', commodity: 'Tomato',
    variety: 'Roma', grade: 'A', arrival_date: day, min_price: '100', max_price: '200', modal_price: '150',
  })
  const first = normalizeRecord(record('1/3/2026'))
  const repeated = normalizeRecord(record('1/3/2026'))
  const nextDay = normalizeRecord(record('2/3/2026'))
  assert.ok(first && repeated && nextDay)
  assert.equal(sourceIdentity(first), sourceIdentity(repeated))
  assert.notEqual(sourceIdentity(first), sourceIdentity(nextDay))
  const result = deduplicateRecords([record('1/3/2026'), record('1/3/2026'), record('2/3/2026')], 'Tomato')
  assert.equal(result.duplicates, 1)
  assert.equal(result.rows.length, 2)
  const syncMigration = source('../supabase/migrations/023_agmarknet_market_price_observations.sql')
  assert.match(syncMigration, /ON CONFLICT \(source_identity\) DO UPDATE/)
  assert.doesNotMatch(syncMigration, /DELETE\s+FROM\s+public\.agricultural_market_price_observations/i)
})

test('historical research remains authorization-gated and reports missing availability without bypassing the gate', () => {
  const route = source('../src/app/api/market-prices/historical/route.ts')
  assert.match(route, /isPublicHistoricalResearchEnabled\(\)/)
  assert.ok(route.indexOf('if (!isPublicHistoricalResearchEnabled())') < route.indexOf('await fetch(upstream'))
  assert.match(route, /historicalResearchRestrictedResponse\(\)/)
  const report = source('../ML_11A_HISTORICAL_DATA_ACQUISITION_REPORT.md')
  assert.match(report, /Permission to store\/redistribute\s*\|\s*Unresolved/i)
  assert.match(report, /price unit\s*\|\s*unverified/i)
})

test('harvest estimate converts area and yield bases, loss and optional revenue deterministically', () => {
  const result = calculateHarvestEstimate(harvestInput)
  assert.equal(result.areaAcres, 4.94)
  assert.equal(result.areaHectares, 2)
  assert.equal(result.grossHarvestKg, 4942.11)
  assert.equal(result.estimatedLossKg, 988.42)
  assert.equal(result.saleableHarvestKg, 3953.69)
  assert.equal(result.estimatedRevenue, 47444.23)
  assert.equal(result.expectedHarvestDate, '2026-04-01')
  assert.equal(result.yieldSource, 'user-entered')
  assert.equal(calculateHarvestEstimate({ ...harvestInput, sellingPricePerKg: undefined }).estimatedRevenue, null)
})

test('harvest estimate rejects invalid area, yield, dates and loss percentages', () => {
  for (const changes of [
    { area: 0 },
    { area: -1 },
    { yieldAmount: 0 },
    { yieldAmount: Number.NaN },
    { sowingDate: '2026-02-30' },
    { expectedDurationDays: 0 },
    { cropLossPercent: -0.1 },
    { cropLossPercent: 100.1 },
    { harvestMethod: 'date', expectedHarvestDate: '2025-12-31' },
    { harvestMethod: 'date', expectedHarvestDate: 'not-a-date' },
  ]) {
    assert.throws(() => calculateHarvestEstimate({ ...harvestInput, ...changes }))
  }
})

test('moving-average forecast requires verified coverage and eight consecutive complete weeks', () => {
  const weeks = Array.from({ length: 8 }, (_, index) => {
    const date = new Date(Date.parse('2026-01-05T00:00:00.000Z') + index * 7 * 86_400_000)
    return { period_start: date.toISOString().slice(0, 10), ordered_quantity: index + 1, coverage_complete: true }
  })
  assert.equal(calculateDemandBaseline(weeks, null).reason, 'coverage_not_verified')
  assert.equal(calculateDemandBaseline(weeks.slice(0, 7), '2026-01-05').reason, 'insufficient_history')
  assert.deepEqual(calculateDemandBaseline(weeks, '2026-01-05'), {
    eligible: true, forecastQuantity: 6.5, completeWeeks: 8, reason: null,
  })
  const gap = weeks.filter(row => row.period_start !== '2026-01-26')
  assert.equal(calculateDemandBaseline(gap, '2026-01-05').reason, 'insufficient_history')
  const zeroDemand = weeks.map(row => ({ ...row, ordered_quantity: 0 }))
  assert.equal(calculateDemandBaseline(zeroDemand, '2026-01-05').forecastQuantity, 0)
  assert.equal(calculateDemandBaseline(weeks.map(row => ({ ...row, coverage_complete: false })), '2026-01-05').completeWeeks, 0)
})

test('demand aggregates separate lifecycle quantities, count multi-supplier orders once, and exclude demo/test records', () => {
  const migration = source('../supabase/migrations/026_public_market_demand_intelligence.sql')
  assert.match(migration, /COUNT\(DISTINCT order_id\)\s+AS order_count/)
  assert.match(migration, /allocation\.order_id = oi\.order_id AND allocation\.farmer_id = oi\.farmer_id/)
  assert.match(migration, /supplier_status = 'delivered'/)
  assert.match(migration, /supplier_status IN \('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped'\)/)
  assert.match(migration, /NOT IN \('cancelled', 'rejected'\)/)
  assert.match(migration, /lower\(u\.email\) NOT LIKE '%demo%'/i)
  assert.match(migration, /lower\(u\.email\) NOT LIKE '%test%'/i)
  assert.match(migration, /market_insights_excluded_orders/)
  assert.match(migration, /product_name_at_order/)
  assert.match(migration, /COUNT\(DISTINCT buyer_id\)/)
  assert.match(migration, /bool_and\(buyer_count >= v_min_public_buyers\)/)
  assert.match(migration, /FROM public\.market_insights_excluded_farmers/)
  assert.match(migration, /JOIN public\.users AS supplier_user/)
  assert.match(migration, /quantity_unit/)
  assert.match(migration, /quintal.*THEN 100/s)
  assert.match(migration, /tonne.*THEN 1000/s)
})

test('demand privacy and zero-versus-missing behavior are enforced by the read-only public aggregate', () => {
  const migration = source('../supabase/migrations/026_public_market_demand_intelligence.sql')
  const route = source('../src/app/api/market-insights/demand/route.ts')
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_public_market_demand/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_public_market_demand\(DATE, DATE\) TO anon, authenticated/)
  assert.match(migration, /'coverage_complete', row\.coverage_complete/)
  assert.doesNotMatch(migration, /'buyer_id'|'email'|'order_id'|'customer_id'/i)
  assert.match(route, /createPublicDataClient\(\)/)
  assert.match(route, /marketDemandWindow/)
  assert.doesNotMatch(route, /getSupabaseAdmin|SUPABASE_SERVICE_ROLE_KEY/)
  assert.match(source('../src/components/marketplace/demand-intelligence.tsx'), /coverage_not_verified|baseline_coverage_required/)
})

test('public demand windows are fixed completed-month-end ranges and reject arbitrary dates', () => {
  assert.deepEqual(marketDemandWindow('2026-03-15', '30'), { from: '2026-01-30', to: '2026-02-28' })
  assert.deepEqual(marketDemandWindow('2026-03-15', '90'), { from: '2025-12-01', to: '2026-02-28' })
  assert.deepEqual(marketDemandWindow('2026-03-15', '365'), { from: '2025-03-01', to: '2026-02-28' })
  assert.throws(() => marketDemandWindow('2026-02-30', '30'), RangeError)
  const migration = source('../supabase/migrations/026_public_market_demand_intelligence.sql')
  assert.match(migration, /p_to <> v_last_complete_month_end/)
  assert.match(migration, /v_period_days NOT IN \(30, 90, 365\)/)
  const cells = migration.match(/observed_cells AS \(([\s\S]*?)\),\s*safe_demand_series/)
  assert.ok(cells)
  assert.match(cells[1], /order_date[\s\S]*COUNT\(DISTINCT buyer_id\)/)
  assert.doesNotMatch(cells[1], /week_start|month_start|window_segment/)
  assert.match(migration, /FROM publishable_items\s+GROUP BY commodity, quantity_unit, date_trunc\('week'/)
  assert.match(migration, /FROM publishable_items\s+GROUP BY commodity, quantity_unit, date_trunc\('month'/)
})

test('product-name snapshots are validated and immutable, with allocation joins retaining order/farmer identity', () => {
  const migration = source('../supabase/migrations/026_public_market_demand_intelligence.sql')
  const lifecycle = source('../supabase/migrations/013_order_references_lifecycle_and_logistics.sql')
  const verification = source('../supabase/migrations/015_physical_consignment_verification.sql')
  const orderCreation = source('../supabase/migrations/005_database_security_and_order_integrity.sql')
  assert.match(migration, /ORDER_ITEM_PRODUCT_REFERENCE_INVALID/)
  assert.match(migration, /ORDER_ITEM_PRODUCT_NAME_SNAPSHOT_INVALID/)
  assert.match(migration, /ORDER_ITEM_PRODUCT_NAME_SNAPSHOT_IMMUTABLE/)
  assert.match(migration, /BEFORE INSERT OR UPDATE OF product_name_at_order/)
  assert.match(migration, /allocation\.order_id = oi\.order_id AND allocation\.farmer_id = oi\.farmer_id/)
  assert.match(migration, /FROM public\.order_items AS oi[\s\S]*LEFT JOIN public\.products AS p ON p\.id = oi\.product_id/)
  assert.match(lifecycle, /PRIMARY KEY \(order_id, farmer_id\)/)
  assert.match(lifecycle, /'pending', 'confirmed', 'processing', 'ready_for_pickup'[\s\S]*'shipped', 'delivered', 'cancelled', 'rejected'/)
  assert.match(lifecycle, /CREATE TRIGGER order_items_create_supplier_allocation\s+AFTER INSERT ON public\.order_items/)
  assert.match(verification, /CREATE TRIGGER order_items_capture_quality_evidence\s+AFTER INSERT ON public\.order_items/)
  assert.match(orderCreation, /INSERT INTO public\.order_items\s*\(\s*order_id, product_id, farmer_id, quantity/)
})

test('completed-period validation and internal table/function permissions remain constrained', () => {
  const migration = source('../supabase/migrations/026_public_market_demand_intelligence.sql')
  assert.match(migration, /MARKET_DEMAND_COVERAGE_CANNOT_START_IN_FUTURE/)
  assert.match(migration, /p_to <> v_last_complete_month_end/)
  assert.match(migration, /market_insights_excluded_farmers ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /REVOKE ALL ON public\.market_insights_excluded_farmers FROM PUBLIC, anon, authenticated, service_role/)
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_public_market_demand\(DATE, DATE\) FROM PUBLIC, anon, authenticated, service_role/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_public_market_demand\(DATE, DATE\) TO anon, authenticated/)
})

test('demand aggregate parser rejects unsafe or malformed quantities', () => {
  const valid = {
    reporting_period: { from_date: '2026-01-01', to_date: '2026-03-31' },
    coverage: {
      verified_from: null, first_observed_order_date: '2026-02-01', last_observed_order_date: '2026-03-20',
      eligible_order_count: 2, completed_order_count: 1, outstanding_order_count: 1,
    },
    commodities: [{
      commodity: 'Tomato', quantity_unit: 'kg', ordered_quantity: 20, completed_sales_quantity: 10,
      outstanding_demand_quantity: 10, order_count: 2, completed_order_count: 1,
      available_supply_quantity: 30, available_supply_count: 3, demand_to_supply_ratio: 2 / 3,
    }],
    weekly_history: [], monthly_history: [],
  }
  const parsed = parseMarketDemandReport(valid)
  assert.equal(parsed?.commodities[0].ordered_quantity, 20)
  assert.equal(parseMarketDemandReport({ ...valid, commodities: [{ ...valid.commodities[0], ordered_quantity: -1 }] }), null)
  assert.equal(parseMarketDemandReport({ ...valid, commodities: [{ ...valid.commodities[0], buyer_id: 'private' }] })?.commodities[0].commodity, 'Tomato')
})
