import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { importTypeScriptModule } from './test-utils/import-typescript.mjs'

const { calculateOrderRoute } = await importTypeScriptModule('src/lib/logistics/route.ts')
const { normalizeNominatimRecord } = await importTypeScriptModule('src/lib/geocoding/nominatim.ts')
const { findStaleApprovedVerificationLocation } = await importTypeScriptModule('src/lib/logistics/verification-location.ts')

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = (path) => readFileSync(resolve(root, path), 'utf8')
const homepage = read('src/app/page.tsx')
const logisticsServer = read('src/lib/logistics/server.ts')
const routeContextMigration = read('supabase/migrations/013_order_references_lifecycle_and_logistics.sql')
const historicalMigration = read('supabase/migrations/015_physical_consignment_verification.sql')
const historicalRouteApi = read('src/app/api/ai/route-optimization/route.ts')
const dispatchApi = read('src/app/api/orders/dispatch/route.ts')
const inventoryApi = read('src/app/api/inventory/route.ts')
const historicalRouteGet = historicalRouteApi.slice(
  historicalRouteApi.indexOf('export async function GET'),
  historicalRouteApi.indexOf('export async function POST'),
)

test('Indian reverse geocoding keeps village, taluka and district distinct', () => {
  const location = normalizeNominatimRecord({
    display_name: 'Maindargi, Akkalkot, Solapur, Maharashtra, India',
    lat: '17.4321',
    lon: '76.1234',
    address: {
      village: 'Maindargi',
      county: 'Akkalkot',
      state_district: 'Solapur',
      state: 'Maharashtra',
      postcode: '413305',
    },
  })
  assert.equal(location?.village, 'Maindargi')
  assert.equal(location?.subdistrict, 'Akkalkot')
  assert.equal(location?.district, 'Solapur')
  assert.equal(location?.state, 'Maharashtra')
  assert.equal(location?.pincode, '413305')
  assert.match(location?.address ?? '', /Maindargi.*Akkalkot/)

  const ambiguous = normalizeNominatimRecord({
    display_name: 'Maindargi, Akkalkot, India',
    lat: 17,
    lon: 76,
    address: { village: 'Maindargi', county: 'Akkalkot' },
  })
  assert.equal(ambiguous?.subdistrict, 'Akkalkot')
  assert.equal(ambiguous?.district, '')
})

test('new route calculations carry current buyer and farmer profile coordinates into route stops', () => {
  const latestContext = {
    order_id: 'order-1',
    order_reference: 'public-to-participants',
    suppliers: [{
      farmer_id: 'farmer-1', farmer_name: 'Private', address: 'Updated pickup',
      lat: 18.1, lng: 74.2, allocations: [{ product_name: 'Onion', quantity: 5, unit: 'kg' }],
    }],
    delivery: { buyer_id: 'buyer-1', buyer_name: 'Private', address: 'Updated delivery', lat: 19.2, lng: 75.3 },
  }
  const route = calculateOrderRoute({ ...latestContext, vehicle_capacity_kg: null })
  assert.deepEqual(route.stops.map((stop) => stop.location), [
    { lat: 18.1, lng: 74.2 },
    { lat: 19.2, lng: 75.3 },
  ])

  assert.match(logisticsServer, /rpc\('get_marketplace_order_route_context'/)
  assert.match(logisticsServer, /data\.delivery\.lat/)
  assert.match(logisticsServer, /value\.lat, lng: value\.lng/)
  assert.match(logisticsServer, /This order is not eligible for route planning/)
  assert.match(dispatchApi, /prepareOrderRoute\(supabase, body\.order_id/)
  assert.match(dispatchApi, /p_route_data: prepared\.route/)
  assert.match(routeContextMigration, /'lat', b\.location_lat/)
  assert.match(routeContextMigration, /'lng', b\.location_lng/)
  assert.match(routeContextMigration, /'lat', f\.location_lat/)
  assert.match(routeContextMigration, /'lng', f\.location_lng/)
})

test('approved verification at a changed pickup or registered point requires revalidation', () => {
  const approvedAtPickup = {
    decision: 'approved', farmer_id: 'farmer-1', location_type: 'farmer_pickup',
    location_lat: 18, location_lng: 74,
  }
  const suppliers = [{ farmer_id: 'farmer-1', lat: 18.1, lng: 74.2 }]
  assert.equal(
    findStaleApprovedVerificationLocation([approvedAtPickup], suppliers, []),
    'farmer_pickup',
  )
  assert.equal(
    findStaleApprovedVerificationLocation([{ ...approvedAtPickup, location_lat: 18.1, location_lng: 74.2 }], suppliers, []),
    null,
  )
  assert.equal(findStaleApprovedVerificationLocation([
    { decision: 'approved', location_type: 'registered_point', verification_point_id: 'vp-1', location_lat: 1, location_lng: 2 },
  ], suppliers, [{ id: 'vp-1', location_lat: 1.1, location_lng: 2 }]), 'registered_point')
  assert.equal(findStaleApprovedVerificationLocation([
    { decision: 'rejected', location_type: 'farmer_pickup', farmer_id: 'farmer-1', location_lat: 1, location_lng: 2 },
  ], suppliers, []), null)
  assert.equal(findStaleApprovedVerificationLocation([
    { decision: 'approved', location_type: 'registered_point', verification_point_id: 'vp-1', location_lat: null, location_lng: null },
  ], suppliers, [{ id: 'vp-1', location_lat: 0, location_lng: 0 }]), 'registered_point')
  assert.match(logisticsServer, /findStaleApprovedVerificationLocation/)
  assert.match(logisticsServer, /Reverify the affected allocation before dispatch/)
  assert.match(logisticsServer, /'ready_for_pickup'/)
})

test('historical dispatched routes remain immutable and are served from their saved snapshots', () => {
  assert.match(historicalMigration, /CREATE TRIGGER logistics_dispatch_snapshots_are_immutable/)
  assert.match(historicalMigration, /CREATE TRIGGER dispatch_route_stops_are_immutable/)
  assert.match(historicalMigration, /CREATE TRIGGER consignment_verifications_are_immutable/)
  assert.match(historicalRouteApi, /order\.status !== 'shipped' && order\.status !== 'delivered'/)
  assert.match(historicalRouteApi, /get_marketplace_dispatch_route_snapshot/)
  assert.doesNotMatch(historicalRouteGet, /prepareOrderRoute/)
})

test('homepage hero uses public listing aggregates and contains no private identities or route details', () => {
  const heroStart = homepage.indexOf('Marketplace network')
  const heroEnd = homepage.indexOf("t('hero.btn_browse_marketplace')", heroStart)
  assert.ok(heroStart >= 0 && heroEnd > heroStart)
  const hero = homepage.slice(heroStart, heroEnd)
  for (const forbidden of ['Ramesh Kumar', 'Suresh FPO', 'ORD-8812', 'Nashik Cluster', 'Pune Agri Hub', '18.21 km', 'EXAMPLE SAVINGS']) {
    assert.doesNotMatch(hero, new RegExp(forbidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
  }
  assert.match(hero, /availableListings\.length/)
  assert.match(hero, /availableSupplierCount/)
  assert.match(hero, /Private to participants/)
  assert.match(hero, /listing\.quantity/)
  assert.match(hero, /listing\.price_per_unit/)
  assert.match(homepage, /if \(loading \|\| user\) return/)
  assert.match(inventoryApi, /identity\?\.role === 'buyer' && identity\.isVerified/)
})
