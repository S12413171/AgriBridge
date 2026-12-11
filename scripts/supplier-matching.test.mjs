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

const normalize = await loadTypeScriptModule('../src/lib/matching/normalize.ts')
const scoring = await loadTypeScriptModule('../src/services/matching/scoring.ts')
const matcherSource = await readFile(new URL('../src/services/matching/matcher.ts', import.meta.url), 'utf8')
const [matchingPage, matchingSearch, procurementLocation, locationPicker, matchingRoute] = await Promise.all([
  readFile(new URL('../src/app/buyer/matching/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/marketplace/matching-search.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/marketplace/procurement-location.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/logistics/location-picker.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/api/matching/find-suppliers/route.ts', import.meta.url), 'utf8'),
])

const cabbageCandidate = (overrides = {}) => ({
  farmer_id: 'farmer-uuid-1',
  farmer_name: 'Supplier One',
  location_lat: 19.99,
  location_lng: 73.78,
  farmer_rating: 4.5,
  product_id: 'product-uuid-1',
  product_name: 'Cabbage',
  category: 'Vegetables',
  variety: 'Golden Acre',
  available_quantity: 80,
  unit: 'kg',
  price_per_unit: 14,
  quality_grade: 'A',
  image_url: null,
  min_order_quantity: 5,
  harvest_date: null,
  availability_date: '2026-12-01',
  is_available: true,
  ...overrides,
})

test('normalizes Supabase many-to-one farmer relations returned as objects or arrays', () => {
  const farmer = { id: 'farmer-uuid-1', name: 'Supplier One' }
  assert.deepEqual(normalize.normalizeRelation(farmer), [farmer])
  assert.deepEqual(normalize.normalizeRelation([farmer]), [farmer])
  assert.deepEqual(normalize.normalizeRelation(null), [])
  assert.match(matcherSource, /normalizeRelation\(product\.farmers\)/)
})

test('matches actual cabbage listing identifiers, stock, price and grade', () => {
  const farmers = normalize.normalizeRelation({
    id: 'farmer-uuid-1',
    name: 'Supplier One',
    location_lat: '19.99',
    location_lng: '73.78',
  })
  const result = scoring.findMatchingSuppliers(
    farmers.map((farmer) => ({
      ...cabbageCandidate(),
      farmer_id: farmer.id,
      farmer_name: farmer.name,
      location_lat: normalize.normalizeCoordinate(farmer.location_lat, -90, 90),
      location_lng: normalize.normalizeCoordinate(farmer.location_lng, -180, 180),
    })),
    { product_name: 'Cabbage', unit: 'kg', required_quantity: 30 },
  )

  assert.equal(result.matches.length, 1)
  assert.equal(result.matches[0].product_id, 'product-uuid-1')
  assert.equal(result.matches[0].available_quantity, 80)
  assert.equal(result.matches[0].price_per_unit, 14)
  assert.equal(result.matches[0].quality_grade, 'A')
})

test('matches normalized product and unit casing', () => {
  const result = scoring.findMatchingSuppliers(
    [cabbageCandidate({ product_name: '  CABBAGE ', unit: 'KG' })],
    { product_name: 'cabbage', unit: 'kg', required_quantity: 30 },
  )

  assert.equal(result.matches.length, 1)
  assert.equal(result.total_quantity, 30)
})

test('reports unmet quantity when eligible suppliers cannot cover the request', () => {
  const result = scoring.findMatchingSuppliers(
    [cabbageCandidate({ available_quantity: 15 })],
    { product_name: 'Cabbage', unit: 'kg', required_quantity: 30 },
  )

  assert.equal(result.total_quantity, 15)
  assert.match(result.recommendations.join(' '), /cover 15 of 30.*15 remains unfilled/i)
})

test('keeps suppliers without coordinates when no distance filter is requested', () => {
  const result = scoring.findMatchingSuppliers(
    [cabbageCandidate({ location_lat: null, location_lng: null })],
    { product_name: 'Cabbage', unit: 'kg', required_quantity: 30 },
  )

  assert.equal(result.matches.length, 1)
  assert.equal(result.matches[0].distance, null)
  assert.equal(result.excluded_missing_coordinates, 0)
})

test('excludes missing-coordinate suppliers from distance-filtered matches and reports them', () => {
  const result = scoring.findMatchingSuppliers(
    [cabbageCandidate({ location_lat: null, location_lng: null })],
    {
      product_name: 'Cabbage',
      unit: 'kg',
      required_quantity: 30,
      max_distance: 100,
      buyer_location: { lat: 19.03, lng: 73.02 },
    },
  )

  assert.equal(result.matches.length, 0)
  assert.equal(result.excluded_missing_coordinates, 1)
  assert.match(result.recommendations.join(' '), /valid coordinates are missing/i)
})

test('distance filtering uses the selected buyer coordinates', () => {
  const supplier = cabbageCandidate()
  const nearby = scoring.findMatchingSuppliers(
    [supplier],
    {
      product_name: 'Cabbage',
      unit: 'kg',
      required_quantity: 30,
      max_distance: 1,
      buyer_location: { lat: supplier.location_lat, lng: supplier.location_lng },
    },
  )
  const distant = scoring.findMatchingSuppliers(
    [supplier],
    {
      product_name: 'Cabbage',
      unit: 'kg',
      required_quantity: 30,
      max_distance: 1,
      buyer_location: { lat: 20.99, lng: 74.78 },
    },
  )

  assert.equal(nearby.matches.length, 1)
  assert.equal(nearby.matches[0].distance, 0)
  assert.equal(distant.matches.length, 0)
})

test('procurement location uses saved buyer coordinates and passes selection to matching', () => {
  assert.match(matchingPage, /fetch\('\/api\/profile\/buyer'\)/)
  assert.match(matchingPage, /buyer_location: profileLocation \?\? undefined/)
  assert.match(matchingPage, /buyer_location: selectedLocation \?\? undefined/)
  assert.match(matchingPage, /<ProcurementLocation/)
  assert.match(matchingSearch, /fetch\('\/api\/profile\/buyer'\)/)
  assert.match(matchingSearch, /isAuthenticatedBuyer/)
  assert.match(matchingSearch, /buyer_location: buyerLocation \?\? undefined/)
  assert.match(matchingSearch, /<ProcurementLocation/)
  assert.match(procurementLocation, /<LocationPicker/)
  assert.match(procurementLocation, /Select on Map/)
  assert.match(procurementLocation, /Change Location/)
  assert.match(procurementLocation, /Clear Location/)
  assert.match(procurementLocation, /Advanced: enter coordinates manually/)
  assert.match(matchingRoute, /buyer_location: z\.object/)
  assert.match(matchingRoute, /criteria\.max_distance === undefined \|\| criteria\.buyer_location !== undefined/)
  assert.match(locationPicker, /navigator\.geolocation\.getCurrentPosition/)
  assert.match(locationPicker, /position\.coords\.accuracy/)
  assert.match(locationPicker, /error\.PERMISSION_DENIED/)
  assert.match(locationPicker, /error\.TIMEOUT/)
  assert.match(locationPicker, /Use current location/)
  assert.match(locationPicker, /!Array\.isArray\(payload\) \|\| !payload\.every\(isGeocodedLocation\)/)
  assert.match(locationPicker, /draggable/)
  assert.match(locationPicker, /event\.preventDefault\(\)/)
  assert.doesNotMatch(locationPicker, /<form\b/i)
  assert.doesNotMatch(locationPicker, /<button(?![^>]*\btype="button")/i)
})

test('empty or invalid procurement criteria never call the matching API', () => {
  assert.match(matchingPage, /if \(!isValidProcurementCriteria\(queryCriteria\)\)/)
  assert.match(matchingPage, /setShowParamEditor\(true\)/)
  assert.match(matchingPage, /const handleResetCriteria[\s\S]*setResult\(null\)[\s\S]*setShowParamEditor\(true\)/)
  assert.doesNotMatch(matchingPage, /void executeMatching\(resetCriteria\)/)
})

test('saved drafts discard invalid and incompatible procurement criteria', () => {
  assert.match(matchingPage, /isValidProcurementCriteria/)
  assert.match(matchingPage, /criteriaMatchesInventory/)
  assert.match(matchingPage, /clearUserDraft\(user\.id, user\.role, MATCHING_DRAFT_ID\)/)
  assert.match(matchingPage, /urlCriteria/)
})

test('Zod field errors are mapped to buyer-safe messages', () => {
  assert.match(matchingRoute, /Select an available crop/)
  assert.match(matchingRoute, /Enter a positive whole quantity/)
  assert.doesNotMatch(matchingRoute, /Too small: expected string/)
})

