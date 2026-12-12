import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import {
  addRoadRouteEstimate,
  insertVerificationStops,
  parseRouteCoordinates,
  routeInsertionStops,
  type OrderRouteEstimate,
  type RouteVerificationPoint,
} from '@/lib/logistics/route'
import { prepareOrderRoute, RoutePreparationError } from '@/lib/logistics/server'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCapacity(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return null
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function isRouteEstimate(value: unknown): value is OrderRouteEstimate {
  if (!isRecord(value)) return false
  return typeof value.order_id === 'string'
    && typeof value.order_reference === 'string'
    && typeof value.total_distance_km === 'number'
    && Array.isArray(value.stops)
}

async function prepareVerificationPreview(
  route: OrderRouteEstimate,
  assignments: unknown[],
  supabase: Awaited<ReturnType<typeof createClient>>,
  verifierUserId: string,
): Promise<OrderRouteEstimate> {
  if (assignments.length > 100 || assignments.some((entry) => !isRecord(entry)
    || typeof entry.farmer_id !== 'string' || !uuidPattern.test(entry.farmer_id))) {
    throw new RoutePreparationError('Provide valid supplier verification-point selections.', 400)
  }
  const farmerIds = assignments.map((entry) => (entry as Record<string, unknown>).farmer_id as string)
  if (new Set(farmerIds).size !== farmerIds.length) {
    throw new RoutePreparationError('Each supplier can only have one verification point.', 400)
  }

  const registeredPointIds = assignments.flatMap((entry) =>
    isRecord(entry) && typeof entry.verification_point_id === 'string'
      && uuidPattern.test(entry.verification_point_id)
      ? [entry.verification_point_id]
      : [],
  )
  let registeredPoints: Array<{
    id: string
    name: string
    address: string
    location_lat: number | string | null
    location_lng: number | string | null
  }> = []
  if (registeredPointIds.length > 0) {
    const { data, error } = await supabase
      .from('verification_points')
      .select('id,name,address,location_lat,location_lng')
      .in('id', Array.from(new Set(registeredPointIds)))
      .eq('is_active', true)
      .eq('authorized_verifier_id', verifierUserId)
    if (error) {
      console.error('Verification preview point lookup failed:', { code: error.code })
      throw new RoutePreparationError('Unable to load authorized verification points.', 503)
    }
    registeredPoints = data || []
    if (registeredPoints.length !== new Set(registeredPointIds).size) {
      throw new RoutePreparationError('Select active verification points assigned to your account.', 403)
    }
  }

  const registeredById = new Map(registeredPoints.map((point) => [point.id, point]))
  const previewPoints: RouteVerificationPoint[] = assignments.map((entry) => {
    if (!isRecord(entry)) throw new RoutePreparationError('Invalid supplier verification-point selection.', 400)
    const farmerId = entry.farmer_id as string
    const registeredId = entry.verification_point_id
    const registered = typeof registeredId === 'string' ? registeredById.get(registeredId) : undefined
    if (registered) {
      const location = parseRouteCoordinates({
        lat: registered.location_lat,
        lng: registered.location_lng,
      })
      if (!location) throw new RoutePreparationError('A selected verification point has invalid coordinates.', 409)
      const pickup = route.stops.find((stop) => stop.type === 'pickup' && stop.farmer_id === farmerId)
      if (!pickup) throw new RoutePreparationError('A supplier allocation was not found on this route.', 409)
      return {
        id: registered.id,
        name: registered.name,
        address: registered.address,
        location,
        farmer_id: farmerId,
        additional_distance_km: 0,
        additional_duration_minutes: 0,
        insertion_after_sequence: pickup.sequence,
        selection_methodology: 'Selected by an authorized administrator for route preview.',
      }
    }

    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    const address = typeof entry.address === 'string' ? entry.address.trim() : ''
    const location = parseRouteCoordinates({ lat: entry.lat, lng: entry.lng })
    const pickup = route.stops.find((stop) => stop.type === 'pickup' && stop.farmer_id === farmerId)
    if (!name || !address || !location || !pickup || registeredId !== undefined) {
      throw new RoutePreparationError('Provide a named, real location for each new verification-point preview.', 400)
    }
    return {
      id: `preview:${farmerId}`,
      name,
      address,
      location,
      farmer_id: farmerId,
      additional_distance_km: 0,
      additional_duration_minutes: 0,
      insertion_after_sequence: pickup.sequence,
      selection_methodology: 'Unregistered location selected by an authorized administrator for preview only.',
    }
  })

  const baseStops = route.stops
    .filter((stop) => stop.type !== 'verification')
    .map((stop, index) => ({ ...stop, sequence: index + 1 }))
  const baseRoute: OrderRouteEstimate = {
    ...route,
    stops: baseStops,
    stop_count: baseStops.length,
    verification_point: null,
    verification_points: [],
    route_geometry: null,
  }
  const routeWithPoints = insertVerificationStops(baseRoute, previewPoints)
  return addRoadRouteEstimate(
    routeWithPoints,
    routeInsertionStops(routeWithPoints).map((stop) => stop.location),
  )
}

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'buyer' && identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only the order buyer or an administrator can view this route.' }, { status: 403 })
  }
  if (identity.role === 'admin') {
    const authorization = await getAdminFaceAuthorization()
    if (!authorization.identity) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
  }

  const orderId = request.nextUrl.searchParams.get('order_id')
  if (!orderId || !uuidPattern.test(orderId)) {
    return NextResponse.json({ error: 'A valid order_id is required.' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data: order, error: orderError } = await supabase
    .from('orders')
    .select('id,status,order_reference')
    .eq('id', orderId)
    .maybeSingle()
  if (orderError) {
    console.error('Historical route order lookup failed:', { code: orderError.code, message: orderError.message })
    return NextResponse.json({ error: 'Unable to load order route history right now.' }, { status: 500 })
  }
  if (!order) return NextResponse.json({ error: 'The order was not found or is not accessible.' }, { status: 404 })
  if (order.status !== 'shipped' && order.status !== 'delivered') {
    return NextResponse.json({ error: 'This order does not have a completed dispatch route yet.' }, { status: 409 })
  }

  const { data: savedRoute, error: routeError } = await supabase.rpc(
    'get_marketplace_dispatch_route_snapshot',
    { p_order_id: orderId },
  )
  if (routeError) {
    console.error('Historical route lookup failed:', { code: routeError.code, message: routeError.message })
    return NextResponse.json({ error: 'Unable to load the saved dispatch route right now.' }, { status: 500 })
  }

  if (!savedRoute || !isRouteEstimate(savedRoute.route_data)) {
    return NextResponse.json({
      status: order.status,
      order_reference: order.order_reference,
      historical_unavailable: true,
    })
  }

  return NextResponse.json({
    ...savedRoute.route_data,
    dispatch_confirmed_at: savedRoute.dispatch_confirmed_at,
    vehicle_capacity_kg: savedRoute.vehicle_capacity_kg,
    historical: true,
  })
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'buyer' && identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only the order buyer or an administrator can view this route.' }, { status: 403 })
  }
  if (identity.role === 'admin') {
    const authorization = await getAdminFaceAuthorization()
    if (!authorization.identity) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid route request body.' }, { status: 400 })
  }
  if (!isRecord(body) || typeof body.order_id !== 'string' || !uuidPattern.test(body.order_id)) {
    return NextResponse.json({ error: 'A valid order_id is required.' }, { status: 400 })
  }

  const capacity = parseCapacity(body.vehicle_capacity_kg)
  if (capacity === undefined) {
    return NextResponse.json({ error: 'Vehicle capacity must be a finite number.' }, { status: 400 })
  }
  if (identity.role !== 'admin' && capacity !== null) {
    return NextResponse.json({ error: 'Only administrators can plan vehicle capacity.' }, { status: 403 })
  }

  try {
    const supabase = await createClient()
    const result = await prepareOrderRoute(supabase, body.order_id, capacity, identity.userId)
    if (body.preview_assignments !== undefined) {
      if (identity.role !== 'admin' || !Array.isArray(body.preview_assignments)) {
        return NextResponse.json({ error: 'Only administrators can preview verification-point assignments.' }, { status: 403 })
      }
      const preview = await prepareVerificationPreview(
        result.route,
        body.preview_assignments,
        supabase,
        identity.userId,
      )
      return NextResponse.json(preview)
    }
    return NextResponse.json(result.route)
  } catch (error) {
    if (error instanceof RoutePreparationError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Order route preparation failed:', error)
    return NextResponse.json({ error: 'Unable to calculate this route right now.' }, { status: 500 })
  }
}
