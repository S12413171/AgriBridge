import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const migration = await readFile(
  new URL('../supabase/migrations/013_order_references_lifecycle_and_logistics.sql', import.meta.url),
  'utf8',
)
const routeSnapshotMigration = await readFile(
  new URL('../supabase/migrations/014_dispatch_route_snapshots.sql', import.meta.url),
  'utf8',
)
const secureRouteHistoryMigration = await readFile(
  new URL('../supabase/migrations/017_secure_dispatch_route_history.sql', import.meta.url),
  'utf8',
)
const routeSource = await readFile(new URL('../src/lib/logistics/route.ts', import.meta.url), 'utf8')
const routeApi = await readFile(new URL('../src/app/api/ai/route-optimization/route.ts', import.meta.url), 'utf8')
const routeServer = await readFile(new URL('../src/lib/logistics/server.ts', import.meta.url), 'utf8')
const routeComponent = await readFile(new URL('../src/components/ai/route-optimization.tsx', import.meta.url), 'utf8')
const dispatchApi = await readFile(new URL('../src/app/api/orders/dispatch/route.ts', import.meta.url), 'utf8')
const statusApi = await readFile(new URL('../src/app/api/orders/update-status/route.ts', import.meta.url), 'utf8')
const orderApi = await readFile(new URL('../src/app/api/orders/route.ts', import.meta.url), 'utf8')
const buyerOrderPage = await readFile(new URL('../src/app/buyer/orders/[id]/page.tsx', import.meta.url), 'utf8')
const farmerOrdersPage = await readFile(new URL('../src/app/farmer/orders/page.tsx', import.meta.url), 'utf8')
const dispatchPage = await readFile(new URL('../src/app/admin/dispatch/page.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(routeSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const route = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)

const supplier = (overrides = {}) => ({
  farmer_id: '10000000-0000-4000-8000-000000000001',
  farmer_name: 'Supplier One',
  address: 'Farm Pickup Address',
  lat: 19.99,
  lng: 73.78,
  allocations: [{ product_name: 'Potatoes', variety: 'Jyoti', quantity: 250, unit: 'kg' }],
  ...overrides,
})

const delivery = {
  buyer_id: '20000000-0000-4000-8000-000000000001',
  buyer_name: 'Buyer One',
  address: 'Buyer Delivery Address',
  lat: 19.03,
  lng: 73.02,
}

test('parses only valid coordinate pairs and rejects missing or out-of-range locations', () => {
  assert.deepEqual(route.parseRouteCoordinates({ lat: '19.99', lng: '73.78' }), { lat: 19.99, lng: 73.78 })
  assert.equal(route.parseRouteCoordinates({ lat: 19, lng: null }), null)
  assert.equal(route.parseRouteCoordinates({ lat: 91, lng: 73 }), null)
  assert.equal(route.parseRouteCoordinates({ lat: 19, lng: 181 }), null)
})

test('builds a direct single-supplier route with actual quantities and a cumulative load', () => {
  const estimate = route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000001',
    order_reference: 'AGB-20261001-0001',
    suppliers: [supplier()],
    delivery,
    vehicle_capacity_kg: 300,
  })

  assert.equal(estimate.mode, 'single_supplier_direct_delivery')
  assert.equal(estimate.supplier_count, 1)
  assert.equal(estimate.stop_count, 2)
  assert.equal(estimate.stops[0].cumulative_load_kg, 250)
  assert.equal(estimate.stops[1].cumulative_load_kg, 0)
  assert.equal(estimate.total_quantity_by_unit.kg, 250)
  assert.ok(estimate.total_distance_km > 0)
  assert.match(estimate.distance_methodology, /not road distance/i)
  assert.match(estimate.duration_assumption, /40 km\/h/i)
})

test('orders multi-supplier pickups from real coordinates and checks converted cumulative weight', () => {
  const secondSupplier = supplier({
    farmer_id: '10000000-0000-4000-8000-000000000002',
    farmer_name: 'Supplier Two',
    lat: 19.95,
    lng: 73.8,
    allocations: [{ product_name: 'Onions', quantity: 1, unit: 'quintal' }],
  })
  const estimate = route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000002',
    order_reference: 'AGB-20261001-0002',
    suppliers: [supplier(), secondSupplier],
    delivery,
    vehicle_capacity_kg: 300,
  })

  assert.equal(estimate.mode, 'multi_supplier_consolidated_pickup')
  assert.equal(estimate.supplier_count, 2)
  assert.equal(estimate.stop_count, 3)
  assert.equal(estimate.total_load_kg, 350)
  assert.equal(estimate.capacity_status, 'exceeded')
  assert.equal(estimate.stops[1].cumulative_load_kg, 350)
  assert.deepEqual(estimate.total_quantity_by_unit, { kg: 250, quintal: 1 })
})

test('does not claim capacity verification for piece-based allocations', () => {
  const estimate = route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000003',
    order_reference: 'AGB-20261001-0003',
    suppliers: [supplier({
      allocations: [{ product_name: 'Cabbage', quantity: 8, unit: 'pieces' }],
    })],
    delivery,
    vehicle_capacity_kg: 100,
  })
  assert.equal(estimate.capacity_status, 'unverified')
  assert.equal(estimate.total_load_kg, null)
  assert.equal(estimate.stops[0].cumulative_load_kg, null)
})

test('allows preliminary routing without capacity and preserves final capacity validation', () => {
  const preliminary = route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000004',
    order_reference: 'AGB-20261001-0004',
    suppliers: [supplier()],
    delivery,
  })
  assert.equal(preliminary.capacity_status, 'not_checked')
  assert.equal(preliminary.vehicle_capacity_kg, null)

  const finalRoute = route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000005',
    order_reference: 'AGB-20261001-0005',
    suppliers: [supplier()],
    delivery,
    vehicle_capacity_kg: 200,
  })
  assert.equal(finalRoute.capacity_status, 'exceeded')
})

test('persists immutable dispatch snapshots atomically using the existing route tables', () => {
  assert.match(routeSnapshotMigration, /^\s*BEGIN;/i)
  assert.match(routeSnapshotMigration.trimEnd(), /COMMIT;$/i)
  assert.match(routeSnapshotMigration, /ALTER TABLE public\.logistics_routes[\s\S]*dispatch_snapshot/i)
  assert.match(routeSnapshotMigration, /ALTER TABLE public\.route_stops[\s\S]*cumulative_load_kg/i)
  assert.match(routeSnapshotMigration, /CREATE UNIQUE INDEX IF NOT EXISTS logistics_routes_one_dispatch_snapshot_per_order/i)
  assert.match(routeSnapshotMigration, /INSERT INTO public\.logistics_routes/i)
  assert.match(routeSnapshotMigration, /INSERT INTO public\.route_stops/i)
  assert.match(routeSnapshotMigration, /UPDATE public\.orders\s+SET status = 'shipped'/i)
})

test('loads saved completed-order route history without recalculating it', () => {
  assert.match(routeApi, /export async function GET/)
  assert.match(routeApi, /supabase\.rpc\(\s*'get_marketplace_dispatch_route_snapshot'/)
  assert.doesNotMatch(routeApi, /\.from\(['"]logistics_routes['"]\)/)
  assert.match(routeApi, /historical_unavailable: true/)
  assert.match(routeComponent, /loadedOrder\.status === 'shipped' \|\| loadedOrder\.status === 'delivered'/)
  assert.match(routeComponent, /\/api\/ai\/route-optimization\?order_id=/)
  assert.match(routeComponent, /Completed orders can only display their saved dispatch route/)
  assert.match(routeComponent, /Historical route details are unavailable/)
})

test('exposes dispatch snapshots only through an authenticated buyer/admin SECURITY DEFINER function', () => {
  assert.match(secureRouteHistoryMigration, /^\s*BEGIN;/i)
  assert.match(secureRouteHistoryMigration.trimEnd(), /COMMIT;$/i)
  assert.match(secureRouteHistoryMigration, /RETURNS JSONB[\s\S]*?STABLE[\s\S]*?SECURITY DEFINER/i)
  assert.match(secureRouteHistoryMigration, /SET search_path = pg_catalog, public, auth, pg_temp/i)
  assert.match(secureRouteHistoryMigration, /v_role IS DISTINCT FROM 'buyer' AND v_role IS DISTINCT FROM 'admin'/i)
  assert.match(secureRouteHistoryMigration, /v_role = 'admin'[\s\S]*?b\.user_id = v_user_id/i)
  assert.match(secureRouteHistoryMigration, /v_order_status NOT IN \('shipped', 'delivered'\)/i)
  assert.match(secureRouteHistoryMigration, /FROM public\.logistics_routes AS lr[\s\S]*?lr\.dispatch_snapshot IS TRUE/i)
  assert.match(secureRouteHistoryMigration, /REVOKE ALL ON FUNCTION public\.get_marketplace_dispatch_route_snapshot\(UUID\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i)
  assert.match(secureRouteHistoryMigration, /GRANT EXECUTE ON FUNCTION public\.get_marketplace_dispatch_route_snapshot\(UUID\)\s+TO authenticated/i)
  assert.doesNotMatch(secureRouteHistoryMigration, /GRANT SELECT ON TABLE public\.logistics_routes/i)
})

test('backfills unique dated order references and generates them with an atomic per-day counter', () => {
  assert.match(migration, /ROW_NUMBER\(\) OVER\s*\(\s*PARTITION BY \(orders\.created_at AT TIME ZONE 'UTC'\)::DATE/i)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS orders_order_reference_key ON public\.orders\(order_reference\)/i)
  assert.match(migration, /ON CONFLICT \(reference_date\) DO UPDATE\s+SET last_value = counters\.last_value \+ 1/i)
  assert.match(migration, /ORDER_REFERENCE_IMMUTABLE/i)
  assert.match(migration, /orders_set_reference_and_profile_delivery/i)
  assert.match(migration, /\nBEGIN;\s*\n/i)
  assert.equal(migration.trimEnd().endsWith('COMMIT;'), true)
  const transactionStart = migration.indexOf('\nBEGIN;')
  const transactionEnd = migration.lastIndexOf('COMMIT;')
  assert.ok(transactionStart >= 0 && transactionStart < migration.indexOf('CREATE TABLE'))
  assert.ok(migration.indexOf('LOCK TABLE public.order_items') > transactionStart)
  assert.ok(migration.indexOf('LOCK TABLE public.order_items') < transactionEnd)
  assert.match(migration, /AND orders\.order_reference IS NULL/i)
  assert.match(migration, /LOCK TABLE public\.order_items IN SHARE ROW EXCLUSIVE MODE/i)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.order_supplier_allocations/i)
  assert.match(migration, /DROP TRIGGER IF EXISTS order_items_create_supplier_allocation/i)
  assert.match(migration, /DROP POLICY IF EXISTS "Order participants can view their supplier allocations"/i)
})

test('creates supplier-specific lifecycle rows and exposes only caller-owned supplier history', () => {
  assert.match(migration, /PRIMARY KEY \(order_id, farmer_id\)/i)
  assert.match(migration, /AFTER INSERT ON public\.order_items/i)
  assert.match(migration, /a\.farmer_id = v_farmer_id/i)
  assert.match(migration, /public\.can_access_order_allocation\(order_id, farmer_id\)/i)
  assert.match(migration, /actor_id UUID REFERENCES public\.users\(id\)/i)
  assert.match(migration, /changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/i)
})

test('enforces farmer, dispatch, buyer receipt, and cancellation rules in database functions', () => {
  assert.match(migration, /v_role <> 'farmer'[\s\S]*?INVALID_STATUS_TRANSITION/i)
  assert.match(migration, /v_allocation\.status = 'pending' AND p_status = 'confirmed'/i)
  assert.match(migration, /v_allocation\.status = 'confirmed' AND p_status = 'processing'/i)
  assert.match(migration, /v_allocation\.status = 'processing' AND p_status = 'ready_for_pickup'/i)
  assert.match(migration, /IF v_role IS DISTINCT FROM 'admin' THEN\s+RAISE EXCEPTION 'DISPATCH_ROLE_REQUIRED'/i)
  assert.match(migration, /a\.status <> 'ready_for_pickup'/i)
  assert.match(migration, /IF v_role <> 'buyer' OR NOT EXISTS/i)
  assert.match(migration, /a\.status <> 'shipped'/i)
  assert.match(migration, /DISPATCH_CAPACITY_EXCEEDED/i)
  assert.match(migration, /DISPATCH_CAPACITY_UNIT_UNSUPPORTED/i)
  assert.match(migration, /availability_manually_disabled/i)
})

test('binds route context and location writes to the authenticated buyer or farmer profile', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_marketplace_order_route_context/i)
  assert.match(migration, /v_role NOT IN \('buyer', 'admin'\)/i)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.current_profile_location/i)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.update_current_profile_location/i)
  assert.match(migration, /COORDINATE_PAIR_REQUIRED/i)
  assert.match(migration, /LOWER\(BTRIM\(district\)\) = 'nashik'[\s\S]*?location_lat = 19\.0760 AND location_lng = 72\.8777/i)
  assert.match(routeApi, /prepareOrderRoute/)
  assert.match(routeServer, /get_marketplace_order_route_context/)
  assert.match(routeServer, /parseRouteCoordinates/)
  assert.match(routeServer, /no valid pickup coordinates/i)
})

test('keeps API authorization and front-end controls aligned with the lifecycle', () => {
  assert.match(dispatchApi, /getAdminFaceAuthorization/)
  assert.match(dispatchApi, /authorization\.identity/)
  assert.match(dispatchApi, /confirm_marketplace_dispatch/)
  assert.match(statusApi, /update_marketplace_order_status/)
  assert.match(orderApi, /order_supplier_allocations/)
  assert.match(orderApi, /order_status_history/)
  assert.match(buyerOrderPage, /status: 'delivered'/)
  assert.match(buyerOrderPage, /Confirm receipt/)
  assert.doesNotMatch(farmerOrdersPage, /updateOrderStatus\(row\.order_id, '(?:shipped|delivered)'/)
  assert.match(dispatchPage, /order\.status === 'ready_for_pickup'/)
})
