import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function orderErrorResponse(message: string): { status: number; error: string } {
  if (message.includes('UNAUTHENTICATED')) {
    return { status: 401, error: 'Please sign in to place an order.' }
  }
  if (message.includes('CUSTOMER_ROLE_REQUIRED')) {
    return { status: 403, error: 'Only buyers can place orders.' }
  }
  if (message.includes('CUSTOMER_VERIFICATION_REQUIRED')) {
    return { status: 403, error: 'Verify your buyer account before placing an order.' }
  }
  if (message.includes('CUSTOMER_PROFILE_NOT_FOUND')) {
    return { status: 403, error: 'Your buyer profile is not available.' }
  }
  if (message.includes('IDEMPOTENCY_KEY_REUSE_CONFLICT')) {
    return { status: 409, error: 'This order request was already used with different details.' }
  }
  if (message.includes('PRODUCT_UNAVAILABLE')) {
    return { status: 409, error: 'One or more products are no longer available.' }
  }
  if (message.includes('INSUFFICIENT_STOCK')) {
    return { status: 409, error: 'Available stock changed. Refresh inventory and try again.' }
  }
  if (message.includes('QUANTITY_BELOW_MINIMUM')) {
    return { status: 400, error: 'The order quantity is below the product minimum.' }
  }
  if (message.includes('INVALID_PRODUCT_ID')) {
    return { status: 400, error: 'One or more selected products are invalid.' }
  }
  if (message.includes('INVALID_QUANTITY')) {
    return { status: 400, error: 'Order quantities must be positive whole numbers.' }
  }
  if (message.includes('INVALID_IDEMPOTENCY_KEY')) {
    return { status: 400, error: 'The order request could not be validated. Please try again.' }
  }
  return { status: 500, error: 'Unable to place the order right now. Please try again.' }
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  if (identity.role !== 'buyer') {
    return NextResponse.json({ error: 'Only customers can create orders' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid order request body' }, { status: 400 })
  }
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length === 0) {
    return NextResponse.json({ error: 'At least one order item is required' }, { status: 400 })
  }

  const idempotencyKey =
    typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : ''
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return NextResponse.json({ error: 'A valid idempotency_key is required' }, { status: 400 })
  }

  const items: Array<{ product_id: string; quantity: number }> = []
  for (const value of body.items) {
    if (!isRecord(value) || typeof value.product_id !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.product_id)) {
      return NextResponse.json({ error: 'A valid product_id is required for every item' }, { status: 400 })
    }
    if (typeof value.quantity !== 'number' || !Number.isSafeInteger(value.quantity) || value.quantity <= 0) {
      return NextResponse.json({ error: 'Quantity must be a positive integer' }, { status: 400 })
    }
    items.push({ product_id: value.product_id, quantity: value.quantity })
  }

  const deliveryAddress = body.delivery_address
  const notes = body.notes
  const deliveryLat = body.delivery_lat
  const deliveryLng = body.delivery_lng
  if (deliveryAddress !== undefined && deliveryAddress !== null && typeof deliveryAddress !== 'string') {
    return NextResponse.json({ error: 'Delivery address must be text' }, { status: 400 })
  }
  if (notes !== undefined && notes !== null && typeof notes !== 'string') {
    return NextResponse.json({ error: 'Order notes must be text' }, { status: 400 })
  }
  if (deliveryLat !== undefined && deliveryLat !== null
    && (typeof deliveryLat !== 'number' || !Number.isFinite(deliveryLat))) {
    return NextResponse.json({ error: 'Delivery latitude must be a finite number' }, { status: 400 })
  }
  if (deliveryLng !== undefined && deliveryLng !== null
    && (typeof deliveryLng !== 'number' || !Number.isFinite(deliveryLng))) {
    return NextResponse.json({ error: 'Delivery longitude must be a finite number' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('create_marketplace_order', {
    p_items: items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
    })),
    p_delivery_address: deliveryAddress ?? null,
    p_delivery_lat: deliveryLat ?? null,
    p_delivery_lng: deliveryLng ?? null,
    p_notes: notes ?? null,
    p_idempotency_key: idempotencyKey,
  })

  if (error) {
    console.error('Marketplace order RPC failed:', {
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    })
    const mappedError = orderErrorResponse(error.message || '')
    return NextResponse.json({ error: mappedError.error }, { status: mappedError.status })
  }

  if (isRecord(data) && typeof data.id === 'string') {
    const { data: savedOrder, error: referenceError } = await supabase
      .from('orders')
      .select('order_reference')
      .eq('id', data.id)
      .maybeSingle()
    if (referenceError) {
      console.error('Order was created but its public reference could not be loaded:', {
        code: referenceError.code,
        message: referenceError.message,
      })
      return NextResponse.json(data)
    }
    return NextResponse.json({
      ...data,
      order_reference: savedOrder?.order_reference ?? null,
    })
  }
  return NextResponse.json(data)
}
