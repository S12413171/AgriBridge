import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const routeSource = await readFile(new URL('../src/lib/logistics/route.ts', import.meta.url), 'utf8')
const verificationMigration = await readFile(
  new URL('../supabase/migrations/015_physical_consignment_verification.sql', import.meta.url),
  'utf8',
)
const dispatchMigration = await readFile(
  new URL('../supabase/migrations/014_dispatch_route_snapshots.sql', import.meta.url),
  'utf8',
)
const routeSnapshotFixMigration = await readFile(
  new URL('../supabase/migrations/021_dispatch_route_verification_stop_snapshot.sql', import.meta.url),
  'utf8',
)
const verificationAssignmentsMigration = await readFile(
  new URL('../supabase/migrations/031_supplier_verification_point_assignments.sql', import.meta.url),
  'utf8',
)
const routeApi = await readFile(new URL('../src/app/api/ai/route-optimization/route.ts', import.meta.url), 'utf8')
const buyerOrderPage = await readFile(new URL('../src/app/buyer/orders/[id]/page.tsx', import.meta.url), 'utf8')
const dispatchApi = await readFile(new URL('../src/app/api/orders/dispatch/route.ts', import.meta.url), 'utf8')
const routeMapSource = await readFile(new URL('../src/components/logistics/route-map.tsx', import.meta.url), 'utf8')
const locationPickerSource = await readFile(
  new URL('../src/components/logistics/location-picker.tsx', import.meta.url),
  'utf8',
)
const verificationPointsPageSource = await readFile(
  new URL('../src/app/admin/verification-points/page.tsx', import.meta.url),
  'utf8',
)
const logisticsServerSource = await readFile(new URL('../src/lib/logistics/server.ts', import.meta.url), 'utf8')
const verificationComponentSource = await readFile(
  new URL('../src/components/logistics/consignment-verification.tsx', import.meta.url),
  'utf8',
)
const { outputText } = ts.transpileModule(routeSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const route = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const evidenceSource = await readFile(
  new URL('../src/lib/logistics/verification-evidence.ts', import.meta.url),
  'utf8',
)
const { outputText: evidenceOutput } = ts.transpileModule(evidenceSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const evidence = await import(`data:text/javascript;base64,${Buffer.from(evidenceOutput).toString('base64')}`)
const historySource = await readFile(
  new URL('../src/lib/logistics/verification-history.ts', import.meta.url),
  'utf8',
)
const { outputText: historyOutput } = ts.transpileModule(historySource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const history = await import(`data:text/javascript;base64,${Buffer.from(historyOutput).toString('base64')}`)
const tileConfigSource = await readFile(
  new URL('../src/lib/logistics/map-tiles.ts', import.meta.url),
  'utf8',
)
const { outputText: tileConfigOutput } = ts.transpileModule(tileConfigSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const tileConfig = await import(`data:text/javascript;base64,${Buffer.from(tileConfigOutput).toString('base64')}`)

function routeFor(supplierCount = 1) {
  const suppliers = Array.from({ length: supplierCount }, (_, index) => ({
    farmer_id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    farmer_name: `Supplier ${index + 1}`,
    lat: 19 + index * 0.1,
    lng: 73 + index * 0.1,
    allocations: [{ product_name: 'Tomato', quantity: 20, unit: 'kg' }],
  }))
  return route.calculateOrderRoute({
    order_id: '40000000-0000-4000-8000-000000000001',
    order_reference: 'AGB-20261201-0001',
    suppliers,
    delivery: { buyer_id: '20000000-0000-4000-8000-000000000001', buyer_name: 'Buyer', lat: 19.5, lng: 73.5 },
  })
}

test('multi-supplier route insertion selects the lowest-cost verification point and reports added time', () => {
  const base = routeFor(2)
  const selected = route.selectVerificationPoint(base.stops, [
    { id: 'far', name: 'Far point', address: 'Far address', location_lat: 28, location_lng: 80 },
    { id: 'near', name: 'Near point', address: 'Near address', location_lat: 19.1, location_lng: 73.1 },
  ])
  assert.equal(selected?.id, 'near')
  assert.equal(selected?.insertion_after_sequence, 1)
  assert.ok(selected.additional_duration_minutes >= 0)
  assert.match(selected.selection_methodology, /Haversine route insertion cost/)
  assert.equal(route.selectVerificationPoint(base.stops, []), null)
  assert.equal(base.inspection_time_minutes, 20)
})

test('verification insertion maps the virtual buyer start to the first actual route stop', () => {
  const base = routeFor(2)
  const point = {
    id: 'verification-1',
    name: 'Pune verification center',
    address: 'Pune',
    location: { lat: 19.2, lng: 73.2 },
    additional_distance_km: 1,
    additional_duration_minutes: 2,
    insertion_after_sequence: 0,
    selection_methodology: 'test',
  }
  const withVerification = route.insertVerificationStop(base, point)

  assert.deepEqual(withVerification.stops.map((stop) => stop.type), [
    'verification',
    'pickup',
    'pickup',
    'delivery',
  ])
  assert.equal(withVerification.stops[0].verification_point_id, point.id)
  assert.equal(withVerification.stops[0].sequence, 1)
  assert.equal(withVerification.stop_count, 4)
})

test('verification insertion follows the selected pickup on a single-supplier route', () => {
  const base = routeFor()
  const withVerification = route.insertVerificationStop(base, {
    id: 'verification-2',
    name: 'Pune verification center',
    address: 'Pune',
    location: { lat: 19.2, lng: 73.2 },
    additional_distance_km: 1,
    additional_duration_minutes: 2,
    insertion_after_sequence: 1,
    selection_methodology: 'test',
  })

  assert.deepEqual(withVerification.stops.map((stop) => stop.type), [
    'pickup',
    'verification',
    'delivery',
  ])
})

test('multi-supplier assignments stay with their pickups and are included in OSRM waypoint order', async () => {
  const originalFetch = globalThis.fetch
  const base = routeFor(2)
  const pickups = base.stops.filter((stop) => stop.type === 'pickup')
  const assignments = pickups.map((pickup, index) => ({
    id: `assigned-point-${index + 1}`,
    name: `Assigned point ${index + 1}`,
    address: `Address ${index + 1}`,
    farmer_id: pickup.farmer_id,
    location: { lat: 19.01 + index * 0.1, lng: 73.01 + index * 0.1 },
    additional_distance_km: 1,
    additional_duration_minutes: 2,
    insertion_after_sequence: pickup.sequence,
    selection_methodology: 'administrator assignment',
  }))
  const assignedRoute = route.insertVerificationStops(base, assignments)
  const expectedStops = []
  for (const pickup of pickups) {
    expectedStops.push(pickup.farmer_id, `assigned-point-${pickups.indexOf(pickup) + 1}`)
  }
  expectedStops.push('delivery')
  assert.deepEqual(assignedRoute.stops.map((stop) =>
    stop.type === 'verification' ? stop.verification_point_id
      : stop.type === 'delivery' ? 'delivery' : stop.farmer_id,
  ), expectedStops)

  const expectedWaypoints = route.routeInsertionStops(assignedRoute)
    .map(({ location }) => `${location.lng},${location.lat}`)
    .join(';')
  let requestedUrl = ''
  globalThis.fetch = async (input) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({
      code: 'Ok',
      routes: [{ distance: 4000, duration: 900, geometry: { coordinates: [[73.5, 19.5], [73, 19]] } }],
    }), { status: 200 })
  }
  try {
    const routed = await route.addRoadRouteEstimate(assignedRoute)
    assert.equal(routed.routing_method, 'road')
    assert.ok(requestedUrl.includes(expectedWaypoints))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('buyer sees an explicitly current route plan before dispatch without replacing snapshots', () => {
  assert.match(buyerOrderPage, /found\?\.status === 'ready_for_pickup'/)
  assert.match(buyerOrderPage, /\/api\/ai\/route-optimization/)
  assert.match(buyerOrderPage, /route_map\.planned_description/)
  assert.match(verificationAssignmentsMigration, /assign_marketplace_verification_points/)
  assert.match(verificationAssignmentsMigration, /get_marketplace_supplier_verification_points/)
  assert.match(verificationAssignmentsMigration, /public\.is_admin_face_authorized\(\)/)
  assert.match(verificationAssignmentsMigration, /point\.is_active IS TRUE/)
  assert.match(verificationAssignmentsMigration, /verification_point_assigned_at/)
  assert.match(verificationAssignmentsMigration, /v_verification_count > 0 THEN 1 ELSE 0 END/)
  assert.match(verificationAssignmentsMigration, /LEFT JOIN public\.verification_points AS vp/)
})

test('uses road geometry and provider distance/duration when OSRM responds', async () => {
  const originalFetch = globalThis.fetch
  const base = routeFor()
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/route\/v1\/driving\//)
    return new Response(JSON.stringify({
      code: 'Ok',
      routes: [{
        distance: 1250,
        duration: 420,
        geometry: { coordinates: [[73, 19], [73.1, 19.1], [73.2, 19.2]] },
      }],
    }), { status: 200 })
  }
  try {
    const road = await route.addRoadRouteEstimate(base)
    assert.equal(road.routing_method, 'road')
    assert.equal(road.total_distance_km, 1.25)
    assert.equal(road.estimated_duration_minutes, 7)
    assert.equal(road.route_geometry?.length, 3)
    assert.match(road.distance_methodology, /OSRM/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OSRM route request includes the saved verification stop in route order', async () => {
  const originalFetch = globalThis.fetch
  const base = routeFor()
  const point = {
    id: 'verification-waypoint',
    name: 'Assigned point',
    address: 'Saved address',
    location: { lat: 19.2, lng: 73.2 },
    additional_distance_km: 1,
    additional_duration_minutes: 2,
    insertion_after_sequence: 1,
    selection_methodology: 'test',
  }
  const routeWithPoint = route.insertVerificationStop(base, point)
  let requestedUrl = ''
  globalThis.fetch = async (input) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify({
      code: 'Ok',
      routes: [{
        distance: 2000,
        duration: 600,
        geometry: { coordinates: [[73, 19], [73.2, 19.2], [73.5, 19.5]] },
      }],
    }), { status: 200 })
  }
  try {
    await route.addRoadRouteEstimate(routeWithPoint)
    assert.match(requestedUrl, /73,19;73\.2,19\.2;73\.5,19\.5/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('labels Haversine fallback when OSRM is unavailable and never claims road geometry', async () => {
  const originalFetch = globalThis.fetch
  const originalWarn = console.warn
  globalThis.fetch = async () => { throw new Error('simulated routing outage') }
  console.warn = () => {}
  try {
    const fallback = await route.addRoadRouteEstimate(routeFor())
    assert.equal(fallback.routing_method, 'haversine_fallback')
    assert.equal(fallback.route_geometry, null)
    assert.match(fallback.distance_methodology, /not road distance/i)
  } finally {
    globalThis.fetch = originalFetch
    console.warn = originalWarn
  }
})

test('requires admin-only capacity and database-verified immutable evidence before dispatch', () => {
  assert.match(routeApi, /identity\.role !== 'admin' && capacity !== null/)
  assert.match(dispatchApi, /PGRST202/)
  assert.match(dispatchApi, /DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS/)
  assert.match(verificationMigration, /^\s*BEGIN;/i)
  assert.match(verificationMigration.trimEnd(), /COMMIT;$/i)
  assert.match(verificationMigration, /CREATE TRIGGER orders_require_verified_consignments/i)
  assert.match(verificationMigration, /DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS/i)
  assert.match(verificationMigration, /DISPATCH_REQUIRES_VERIFICATION_SNAPSHOT/i)
  assert.match(verificationMigration, /consignment_verifications_are_immutable/i)
  assert.match(verificationMigration, /BEFORE INSERT OR UPDATE OR DELETE ON public\.route_stops/i)
  assert.match(verificationMigration, /PERFORM public\.refresh_marketplace_order_status\(p_order_id\)/i)
  assert.match(verificationMigration, /VERIFICATION_AI_ASSESSMENT_REQUIRED/i)
  assert.match(verificationMigration, /agribridge-consignments[\s\S]*FALSE/i)
})

test('allows verification stops in migration 014 and validates an insertion stop count', () => {
  assert.match(dispatchMigration, /CHECK \(type IN \('pickup', 'delivery', 'verification'\)\)/i)
  assert.doesNotMatch(dispatchMigration, /stop->>'type' NOT IN \('pickup', 'delivery'\)/i)
  assert.match(dispatchMigration, /stop->>'type' NOT IN \('pickup', 'delivery', 'verification'\)/i)
  assert.match(dispatchMigration, /v_expected_stop_count := v_supplier_count \+ 1/i)
  assert.match(dispatchMigration, /verification_point_id UUID/i)
  assert.match(dispatchMigration, /DISPATCH_VERIFICATION_POINT_INVALID/i)
})

test('dispatch snapshot migration names the verification point route-stop column', () => {
  const routeStopInsert = routeSnapshotFixMigration.match(
    /INSERT INTO public\.route_stops\s*\(([\s\S]*?)\)\s*VALUES\s*\(([\s\S]*?)\);/i,
  )
  assert.ok(routeStopInsert)
  assert.match(routeStopInsert[1], /verification_point_id/i)
  assert.match(routeStopInsert[2], /v_stop->>'verification_point_id'/i)
  assert.match(routeSnapshotFixMigration, /GRANT EXECUTE ON FUNCTION public\.confirm_marketplace_dispatch_with_route/i)
})

test('includes configurable proximity validation and order-time evidence snapshots', () => {
  assert.match(verificationMigration, /max_device_distance_km/i)
  assert.match(verificationMigration, /VERIFICATION_DEVICE_LOCATION_TOO_FAR/i)
  assert.match(verificationMigration, /6371 \* 2 \* ASIN/i)
  assert.match(verificationMigration, /order_quality_evidence_snapshots/i)
  assert.match(verificationMigration, /snapshot_source TEXT NOT NULL/i)
  assert.match(verificationMigration, /legacy_migration/i)
  assert.match(verificationMigration, /captured_at/i)
})

test('allows rejected allocation re-verification without dispatching and locks resolution', () => {
  assert.match(verificationMigration, /v_order\.status NOT IN \('ready_for_pickup', 'rejected'\)/i)
  assert.match(verificationMigration, /VERIFICATION_RESOLUTION_DISPATCH_LOCKED/i)
  assert.match(verificationMigration, /FOR UPDATE;/i)
  assert.match(verificationMigration, /dispatch_confirmed_at IS NOT NULL/i)
})

test('generates authoritative verification snapshot contents and protects both route stop references', () => {
  assert.match(verificationMigration, /SELECT DISTINCT ON \(cv\.order_item_id\) cv\.\*/i)
  assert.match(verificationMigration, /v_snapshot->'verification_snapshot' IS DISTINCT FROM v_authoritative_snapshot/i)
  assert.match(verificationMigration, /OLD\.route_id IS DISTINCT FROM NEW\.route_id/i)
  assert.match(verificationMigration, /old_lr\.dispatch_snapshot IS TRUE/i)
  assert.match(verificationMigration, /new_lr\.dispatch_snapshot IS TRUE/i)
})

test('parses complete original order-time quality assessment evidence', () => {
  const parsed = evidence.parseHistoricalQualityAssessment({
    product_id: '30000000-0000-4000-8000-000000000001',
    image_sha256: 'a'.repeat(64),
    detected_count: 7,
    fresh_count: 5,
    defective_count: 2,
    visible_freshness_percentage: 71.4,
    detections: [],
    model_version: 'yolo-v1',
    assessed_at: '2026-11-30T12:00:00Z',
  })

  assert.deepEqual(parsed, {
    state: 'complete',
    modelVersion: 'yolo-v1',
    freshCount: 5,
    defectiveCount: 2,
    freshnessPercentage: 71.4,
    imageSha256: 'a'.repeat(64),
  })
})

test('recognizes legacy unavailable and null original quality evidence', () => {
  assert.deepEqual(evidence.parseHistoricalQualityAssessment({
    status: 'unavailable',
    snapshot_source: 'legacy_migration',
    captured_at: '2026-12-01T00:00:00Z',
  }), { state: 'unavailable' })
  assert.deepEqual(evidence.parseHistoricalQualityAssessment(null), { state: 'none' })
  assert.deepEqual(evidence.parseHistoricalQualityAssessment(undefined), { state: 'none' })
})

test('omits missing hashes and invalid fields from partial assessment evidence', () => {
  const missingHash = evidence.parseHistoricalQualityAssessment({
    model_version: 'yolo-v1',
    fresh_count: 0,
    defective_count: 2,
    visible_freshness_percentage: 0,
  })
  assert.deepEqual(missingHash, {
    state: 'partial',
    modelVersion: 'yolo-v1',
    freshCount: 0,
    defectiveCount: 2,
    freshnessPercentage: 0,
  })

  const incomplete = evidence.parseHistoricalQualityAssessment({
    model_version: '',
    fresh_count: '5',
    defective_count: -1,
    visible_freshness_percentage: 101,
    image_sha256: 'not-a-hash',
  })
  assert.deepEqual(incomplete, { state: 'partial' })
  assert.deepEqual(evidence.parseHistoricalQualityAssessment({}), { state: 'partial' })
})

test('distinguishes empty verification history from failed history retrieval', () => {
  assert.deepEqual(history.normalizeVerificationHistory([], null), {
    status: 'pending',
    rows: [],
  })

  const failed = history.normalizeVerificationHistory(null, {
    code: '42501',
    message: 'permission denied for relation consignment_verifications',
  })
  assert.deepEqual(failed, {
    status: 'failed',
    rows: [],
    code: '42501',
    message: 'permission denied for relation consignment_verifications',
  })
  assert.equal(history.normalizeVerificationHistory(null, null).status, 'failed')
  assert.match(logisticsServerSource, /normalizeVerificationHistory\(verificationSnapshot, verificationError\)/)
  assert.match(logisticsServerSource, /code: history\.code,[\s\S]*message: history\.message/)
  assert.match(logisticsServerSource, /\.from\('consignment_verifications'\)/)
  assert.match(logisticsServerSource, /getSupabaseAdmin\(\)[\s\S]*\.from\('consignment_verifications'\)/)
  assert.doesNotMatch(logisticsServerSource, /Apply migration 015 before final dispatch/)
  assert.match(verificationComponentSource, /Physical verification pending:/)
})

test('configures OpenStreetMap-compatible route-map tiles with attribution', () => {
  const defaults = tileConfig.getMapTileConfiguration('', '')
  assert.equal(defaults.url, 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png')
  assert.match(defaults.attribution, /openstreetmap\.org\/copyright/)

  const configured = tileConfig.getMapTileConfiguration(
    'https://tiles.example.test/{z}/{x}/{y}.png',
    '&copy; Example tiles',
  )
  assert.deepEqual(configured, {
    url: 'https://tiles.example.test/{z}/{x}/{y}.png',
    attribution: '&copy; Example tiles',
  })
  assert.doesNotMatch(routeMapSource, /cartocdn/i)
  assert.match(routeMapSource, /tileerror/)
  assert.match(routeMapSource, /zoomControl/)
  assert.match(routeMapSource, /fitBounds/)
  assert.match(routeMapSource, /stop\.type === 'verification'/)
})

test('route map groups exact shared locations and lets users focus accessible stops', () => {
  assert.match(routeMapSource, /const locationKey = `\$\{stop\.location\.lat\}:\$\{stop\.location\.lng\}`/)
  assert.match(routeMapSource, /FocusSelectedStop location=\{selectedStop\?\.location \?\? null\}/)
  assert.match(routeMapSource, /aria-pressed=\{selectedStopKey ===/)
  assert.match(routeMapSource, /title=\{title\}[\s\S]*alt=\{title\}/)
  assert.match(routeMapSource, /role="alert"[\s\S]*Route coordinates are missing or invalid/)
  assert.match(routeMapSource, /routeStops\.some\(\(stop\) => stop\.type === 'pickup'/)
  assert.match(routeMapSource, /route-network-marker__labels/)
  assert.match(routeMapSource, /labels\.push\(\{ label: 'V', type: 'verification' \}\)/)
  assert.match(routeMapSource, /Verification status:/)
  assert.match(routeMapSource, /Physical verification recorded at farmer pickup/)
  assert.doesNotMatch(routeMapSource, /String\(group\.stops\.length\)/)
  assert.match(routeMapSource, /!hasVerificationWaypoint/)
  assert.match(routeMapSource, /historical\s*\?/)
  assert.match(routeMapSource, /route_map\.verification_not_in_snapshot/)
  assert.match(routeMapSource, /route_map\.verification_unavailable/)
  assert.match(routeMapSource, /route_map\.verification_pending/)
  assert.match(routeMapSource, /route_map\.verification_not_in_route/)
  assert.match(routeMapSource, /route_map\.verification_point/)
})

test('location picker is safe inside the verification-point form', () => {
  const sourceFile = ts.createSourceFile(
    'location-picker.tsx',
    locationPickerSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const forms = []
  const buttonsWithoutButtonType = []
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) && ts.isIdentifier(node.tagName)) {
      if (node.tagName.text === 'form') forms.push(node)
      if (node.tagName.text === 'button') {
        const typeAttribute = node.attributes.properties.find((attribute) =>
          ts.isJsxAttribute(attribute)
          && ts.isIdentifier(attribute.name)
          && attribute.name.text === 'type',
        )
        if (!typeAttribute || typeAttribute.initializer?.text !== 'button') {
          buttonsWithoutButtonType.push(node)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)

  assert.equal(forms.length, 0, 'LocationPicker must not render a nested form')
  assert.equal(buttonsWithoutButtonType.length, 0, 'all picker buttons must not submit the parent form')
  assert.match(locationPickerSource, /event\.key === 'Enter'[\s\S]*event\.preventDefault\(\)[\s\S]*void searchAddress\(\)/)
  assert.match(verificationPointsPageSource, /<form onSubmit={savePoint}[\s\S]*<LocationPicker/)
})
