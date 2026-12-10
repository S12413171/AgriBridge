import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function loadTypeScriptModule(path) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

const scoring = await loadTypeScriptModule('../src/services/matching/scoring.ts')
const [
  orderRpc,
  orderRoute,
  orderApi,
  createOrderApi,
  matchingPage,
  physicalVerification,
  allocationMigration,
  localization,
  fixOne,
] = await Promise.all([
  readFile(new URL('../supabase/migrations/011_atomic_order_alias_and_integrity_fix.sql', import.meta.url), 'utf8'),
  readFile(new URL('../src/lib/logistics/route.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/api/orders/route.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/api/orders/create/route.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/buyer/matching/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/migrations/015_physical_consignment_verification.sql', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/migrations/013_order_references_lifecycle_and_logistics.sql', import.meta.url), 'utf8'),
  readFile(new URL('../src/contexts/LanguageContext.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../scripts/fix-01-stabilization.test.mjs', import.meta.url), 'utf8'),
])

function candidate(overrides = {}) {
  return {
    farmer_id: 'farmer-1',
    farmer_name: 'Supplier One',
    location_lat: 19,
    location_lng: 73,
    farmer_rating: 4.5,
    product_id: 'product-1',
    product_name: 'Cabbage',
    category: 'Vegetables',
    variety: 'Golden Acre',
    available_quantity: 100,
    unit: 'kg',
    price_per_unit: 14,
    quality_grade: 'A',
    image_url: null,
    min_order_quantity: 10,
    harvest_date: null,
    availability_date: '2026-12-01',
    is_available: true,
    quality_assessment_available: true,
    ...overrides,
  }
}

function criteria(overrides = {}) {
  return {
    product_name: 'Cabbage',
    unit: 'kg',
    required_quantity: 50,
    strategy: 'balanced',
    ...overrides,
  }
}

test('1. one supplier fulfills complete demand', () => {
  const result = scoring.findMatchingSuppliers(
    [candidate({ available_quantity: 80 })],
    criteria(),
  )
  assert.equal(result.is_complete, true)
  assert.equal(result.total_quantity, 50)
  assert.equal(result.optimal_combination[0].allocated_quantity, 50)
  assert.equal(result.optimal_combination[0].available_quantity, 80)
})

test('2. multiple farmers fulfill complete demand', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', available_quantity: 30 }),
    candidate({ farmer_id: 'f2', farmer_name: 'Supplier Two', product_id: 'p2', available_quantity: 30 }),
  ], criteria())
  assert.equal(result.is_complete, true)
  assert.equal(result.optimal_combination.length, 2)
  assert.equal(result.total_quantity, 50)
})

test('3. insufficient combined inventory is reported explicitly', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', available_quantity: 20 }),
    candidate({ farmer_id: 'f2', product_id: 'p2', available_quantity: 20 }),
  ], criteria())
  assert.equal(result.is_complete, false)
  assert.equal(result.total_quantity, 40)
  assert.equal(result.remaining_quantity, 10)
})

test('4. minimum order quantities prevent infeasible complete allocations', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', available_quantity: 10, min_order_quantity: 10 }),
    candidate({ farmer_id: 'f2', product_id: 'p2', available_quantity: 10, min_order_quantity: 10 }),
  ], criteria({ required_quantity: 15 }))
  assert.equal(result.is_complete, false)
  assert.equal(result.total_quantity, 10)
  assert.ok(result.optimal_combination.every(match => match.allocated_quantity >= match.min_order_quantity))
})

test('4b. fractional MOQ is enforced using its whole-unit effective minimum', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ available_quantity: 1.5, min_order_quantity: 1.2 }),
  ], criteria({ required_quantity: 1 }))
  assert.equal(result.matches.length, 0)
  assert.equal(result.is_complete, false)
})

test('5. incompatible units are excluded', () => {
  const result = scoring.findMatchingSuppliers([candidate({ unit: 'quintal' })], criteria())
  assert.equal(result.matches.length, 0)
})

test('6. commodity and variety mismatches are excluded', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_name: 'Tomato' }),
    candidate({ product_id: 'p2', variety: 'Pusa Ruby' }),
  ], criteria({ variety: 'Golden Acre' }))
  assert.equal(result.matches.length, 0)
})

test('7. maximum price and distance constraints are enforced', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', price_per_unit: 15, location_lat: 19, location_lng: 73 }),
    candidate({ farmer_id: 'f2', product_id: 'p2', price_per_unit: 25, location_lat: 20, location_lng: 74 }),
  ], criteria({
    max_price: 20,
    max_distance: 50,
    buyer_location: { lat: 19, lng: 73 },
  }))
  assert.equal(result.matches.length, 1)
  assert.equal(result.matches[0].product_id, 'p1')
})

test('8. procurement strategies genuinely affect allocation order', () => {
  const suppliers = [
    candidate({
      product_id: 'cheap',
      farmer_name: 'Cheap',
      price_per_unit: 10,
      location_lat: 25,
      location_lng: 75,
    }),
    candidate({
      farmer_id: 'farmer-2',
      product_id: 'near',
      farmer_name: 'Near',
      price_per_unit: 20,
      location_lat: 19,
      location_lng: 73,
    }),
  ]
  const buyerLocation = { lat: 19, lng: 73 }
  const cheapest = scoring.findMatchingSuppliers(suppliers, criteria({ strategy: 'lowest_cost', buyer_location: buyerLocation }))
  const nearest = scoring.findMatchingSuppliers(suppliers, criteria({ strategy: 'nearest', buyer_location: buyerLocation }))
  const fewest = scoring.findMatchingSuppliers(suppliers, criteria({ strategy: 'fewest_suppliers', buyer_location: buyerLocation }))
  assert.equal(cheapest.optimal_combination[0].product_id, 'cheap')
  assert.equal(nearest.optimal_combination[0].product_id, 'near')
  assert.equal(fewest.optimal_combination.length, 1)
})

test('9. weighted average price and subtotals use actual listing prices', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', available_quantity: 30, price_per_unit: 10 }),
    candidate({ farmer_id: 'f2', product_id: 'p2', available_quantity: 30, price_per_unit: 20 }),
  ], criteria())
  assert.equal(result.total_cost, result.optimal_combination.reduce(
    (sum, match) => sum + match.allocated_quantity * match.price_per_unit,
    0,
  ))
  assert.equal(result.weighted_average_unit_price, result.total_cost / result.total_quantity)
})

test('10. manual allocation adjustment recalculates exact totals', () => {
  const result = scoring.findMatchingSuppliers([candidate()], criteria())
  const adjusted = result.optimal_combination.map(match => ({
    ...match,
    allocated_quantity: 40,
    total_cost: 40 * match.price_per_unit,
  }))
  const summary = scoring.getAllocationSummary(adjusted, 50)
  assert.equal(summary.allocated_quantity, 40)
  assert.equal(summary.remaining_quantity, 10)
  assert.equal(summary.produce_subtotal, 560)
})

test('11. supplier removal recalculates selection and fulfilment', () => {
  const result = scoring.findMatchingSuppliers([
    candidate({ product_id: 'p1', available_quantity: 30 }),
    candidate({ farmer_id: 'f2', product_id: 'p2', available_quantity: 30 }),
  ], criteria())
  const remaining = result.optimal_combination.filter(match => match.product_id !== result.optimal_combination[0].product_id)
  const summary = scoring.getAllocationSummary(remaining, 50)
  assert.equal(summary.selected_supplier_count, 1)
  assert.equal(summary.is_complete, false)
})

test('12. RPC locks listings and rechecks stock concurrently', () => {
  assert.match(orderRpc, /FROM public\.products AS p[\s\S]*FOR UPDATE/)
  assert.match(orderRpc, /IF v_product\.quantity < v_quantity THEN[\s\S]*INSUFFICIENT_STOCK/)
  assert.match(orderRpc, /SET quantity = quantity - v_quantity/)
})

test('13. client pricing is not accepted and server prices are authoritative', () => {
  assert.doesNotMatch(createOrderApi, /price_per_unit/)
  assert.match(orderRpc, /v_subtotal := v_quantity \* v_product\.price_per_unit/)
  assert.match(orderRpc, /price_per_unit, v_subtotal/)
})

test('14. duplicate submissions are prevented by database idempotency', () => {
  assert.match(orderRpc, /ON CONFLICT \(buyer_id, idempotency_key\)/)
  assert.match(orderRpc, /IDEMPOTENCY_KEY_REUSE_CONFLICT/)
  assert.match(createOrderApi, /p_idempotency_key: idempotencyKey/)
})

test('15. farmer-specific order visibility remains scoped by allocation ownership', () => {
  assert.match(orderApi, /\.eq\('farmer_id', farmerId\)/)
  assert.match(orderApi, /\.in\('id', orderIds\)/)
  assert.match(allocationMigration, /can_access_order_allocation/)
})

test('16. every allocation independently requires physical verification', () => {
  assert.match(physicalVerification, /latest\.decision IS DISTINCT FROM 'approved'/)
  assert.match(physicalVerification, /DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS/)
  assert.match(physicalVerification, /order_item_id UUID NOT NULL REFERENCES public\.order_items/)
})

test('17. multi-supplier route planning remains compatible', () => {
  assert.match(orderRoute, /multi_supplier_consolidated_pickup/)
  assert.match(orderRoute, /supplier_count/)
  assert.match(orderRoute, /suppliers\.flatMap/)
})

test('18. account-scoped procurement drafts restore allocations and criteria', () => {
  assert.match(matchingPage, /loadUserDraft\(user\.id, user\.role, MATCHING_DRAFT_ID/)
  assert.match(matchingPage, /allocations: manualAllocations/)
  assert.match(matchingPage, /restoredAllocations\.current/)
  assert.match(fixOne, /versioned drafts restore only for the matching account/)
})

test('19. procurement controls have English, Hindi and Marathi translations', () => {
  for (const key of [
    'matching.field_variety',
    'matching.field_strategy',
    'matching.requested_quantity',
    'matching.allocated_quantity',
    'matching.remaining_quantity',
    'matching.produce_subtotal',
    'matching.weighted_average',
  ]) {
    assert.match(localization, new RegExp(`'${key}': \\{ en:.*hi:.*mr:`))
  }
})

test('20. existing single-supplier workflow remains valid', () => {
  const result = scoring.findMatchingSuppliers(
    [candidate({ available_quantity: 50, min_order_quantity: 5 })],
    criteria({ required_quantity: 50 }),
  )
  assert.equal(result.is_complete, true)
  assert.equal(result.optimal_combination.length, 1)
  assert.match(createOrderApi, /create_marketplace_order/)
})
