import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { OrderRouteEstimate } from '@/lib/logistics/route'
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
    return NextResponse.json(result.route)
  } catch (error) {
    if (error instanceof RoutePreparationError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Order route preparation failed:', error)
    return NextResponse.json({ error: 'Unable to calculate this route right now.' }, { status: 500 })
  }
}
