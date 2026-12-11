import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { OrderStatus } from '@/types/orders'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  if (!['farmer', 'buyer', 'admin'].includes(identity.role)) {
    return NextResponse.json({ error: 'Not authorized to update orders' }, { status: 403 })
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
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const requestBody = body as Record<string, unknown>
  if (typeof requestBody.order_id !== 'string' || typeof requestBody.status !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestBody.order_id)) {
    return NextResponse.json({ error: 'order_id and status are required' }, { status: 400 })
  }

  const allowedStatuses: OrderStatus[] = [
    'pending', 'confirmed', 'processing', 'ready_for_pickup',
    'shipped', 'delivered', 'cancelled', 'rejected',
  ]
  if (!allowedStatuses.includes(requestBody.status as OrderStatus)) {
    return NextResponse.json({ error: 'Invalid order status' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('update_marketplace_order_status', {
    p_order_id: requestBody.order_id,
    p_status: requestBody.status,
    p_notes: typeof requestBody.notes === 'string' ? requestBody.notes : null,
  })

  if (error) {
    const message = error.message || 'Failed to update order status'
    if (message.includes('UNAUTHENTICATED')) {
      return NextResponse.json({ error: 'Please sign in to update this order.' }, { status: 401 })
    }
    if (message.includes('FORBIDDEN') || message.includes('CUSTOMER_STATUS_FORBIDDEN')
      || message.includes('FARMER_STATUS_FORBIDDEN') || message.includes('DISPATCH_ROLE_REQUIRED')
      || message.includes('FACE_AUTH_REQUIRED')) {
      return NextResponse.json({ error: 'You are not authorized to perform this order action.' }, { status: 403 })
    }
    if (message.includes('ORDER_NOT_FOUND')) {
      return NextResponse.json({ error: 'The order was not found or is not accessible.' }, { status: 404 })
    }
    if (message.includes('USE_DISPATCH_CONFIRMATION_ENDPOINT')) {
      return NextResponse.json({ error: 'Shipment status can only be set by confirming an authorized dispatch.' }, { status: 400 })
    }
    if (message.includes('INVALID_STATUS_TRANSITION') || message.includes('RECEIPT_CONFIRMATION_REQUIRES_SHIPPED_ORDER')) {
      return NextResponse.json({ error: 'This order cannot move to that status yet. Refresh and check its current state.' }, { status: 409 })
    }
    console.error('Order status update failed:', { code: error.code, message })
    return NextResponse.json({ error: 'Unable to update order status right now.' }, { status: 500 })
  }

  return NextResponse.json(data)
}
