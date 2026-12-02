import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { prepareOrderRoute, RoutePreparationError } from '@/lib/logistics/server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mapDispatchError(message: string, code: string): { status: number; error: string } {
  if (code === 'PGRST202' || code === '42883') {
    return {
      status: 503,
      error: 'Dispatch is not available because migration 014 is not applied. Apply migrations 014 and 015, then retry.',
    }
  }
  if (message.includes('UNAUTHENTICATED')) return { status: 401, error: 'Please sign in to confirm dispatch.' }
  if (message.includes('DISPATCH_ROLE_REQUIRED')) return { status: 403, error: 'Only an authorized dispatcher can confirm shipment.' }
  if (message.includes('VERIFICATION_ROLE_REQUIRED')) return { status: 403, error: 'Only an authorized verifier can confirm shipment.' }
  if (message.includes('ORDER_NOT_FOUND')) return { status: 404, error: 'The order was not found.' }
  if (message.includes('DISPATCH_REQUIRES_ALL_ALLOCATIONS_READY')) {
    return { status: 409, error: 'Every supplier allocation must be ready for pickup before dispatch.' }
  }
  if (message.includes('DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS')) {
    return { status: 409, error: 'Every supplier product allocation must pass physical verification before dispatch.' }
  }
  if (message.includes('DISPATCH_REQUIRES_VERIFICATION_SNAPSHOT')) {
    return { status: 409, error: 'The immutable verification snapshot is incomplete. Refresh the route and retry.' }
  }
  if (message.includes('DISPATCH_CAPACITY_EXCEEDED')) return { status: 409, error: 'The order load exceeds the selected vehicle capacity.' }
  if (message.includes('DISPATCH_CAPACITY_UNIT_UNSUPPORTED')) {
    return { status: 409, error: 'The order contains non-weight units; dispatch capacity cannot be verified in kilograms.' }
  }
  if (message.includes('INVALID_VEHICLE_CAPACITY')) return { status: 400, error: 'Enter a vehicle capacity between 1 and 100000 kg.' }
  if (message.includes('DISPATCH_ALREADY_CONFIRMED_OR_ORDER_NOT_READY')) {
    return { status: 409, error: 'This order is no longer ready for dispatch or has already been dispatched.' }
  }
  if (message.includes('DISPATCH_ROUTE') || message.includes('DISPATCH_PICKUP_SNAPSHOT')
    || message.includes('DISPATCH_DELIVERY_SNAPSHOT') || message.includes('DISPATCH_ALLOCATION_SNAPSHOT')) {
    return { status: 409, error: 'The route no longer matches the order and saved locations. Refresh and recalculate it.' }
  }
  if (message.includes('DISPATCH_DELIVERY_COORDINATES_REQUIRED')) {
    return { status: 409, error: 'Save the buyer delivery coordinates before confirming dispatch.' }
  }
  return { status: 500, error: 'Unable to confirm dispatch right now.' }
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only an authorized dispatcher can confirm shipment.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid dispatch request body.' }, { status: 400 })
  }
  if (!isRecord(body) || typeof body.order_id !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.order_id)) {
    return NextResponse.json({ error: 'A valid order_id is required.' }, { status: 400 })
  }
  if (typeof body.vehicle_capacity_kg !== 'number'
    || !Number.isFinite(body.vehicle_capacity_kg)
    || body.vehicle_capacity_kg <= 0
    || body.vehicle_capacity_kg > 100000) {
    return NextResponse.json({ error: 'Vehicle capacity must be between 1 and 100000 kg.' }, { status: 400 })
  }
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    return NextResponse.json({ error: 'Dispatch notes must be text.' }, { status: 400 })
  }

  const supabase = await createClient()
  let prepared: Awaited<ReturnType<typeof prepareOrderRoute>>
  try {
    prepared = await prepareOrderRoute(supabase, body.order_id, body.vehicle_capacity_kg, identity.userId)
  } catch (routeError) {
    if (routeError instanceof RoutePreparationError) {
      return NextResponse.json({ error: routeError.message }, { status: routeError.status })
    }
    console.error('Dispatch route preparation failed:', routeError)
    return NextResponse.json({ error: 'Unable to prepare the dispatch route right now.' }, { status: 500 })
  }
  if (prepared.status !== 'ready_for_pickup') {
    return NextResponse.json({ error: 'Only orders ready for pickup can be dispatched.' }, { status: 409 })
  }
  if (prepared.route.capacity_status !== 'within_capacity') {
    return NextResponse.json({
      error: prepared.route.capacity_status === 'exceeded'
        ? 'The order load exceeds the selected vehicle capacity.'
        : 'Vehicle capacity could not be verified for this order.',
    }, { status: 409 })
  }

  const { data, error } = await supabase.rpc('confirm_marketplace_dispatch_with_route', {
    p_order_id: body.order_id,
    p_vehicle_capacity_kg: body.vehicle_capacity_kg,
    p_notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) || null : null,
    p_route_data: prepared.route,
  })

  if (error) {
    const mapped = mapDispatchError(error.message || '', error.code || '')
    if (mapped.status === 500) {
      console.error(`Dispatch confirmation failed (${error.code || 'unknown'}): ${error.message || 'No backend error message'}`)
    }
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  return NextResponse.json({ ...data, route: prepared.route })
}
