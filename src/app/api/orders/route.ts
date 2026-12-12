import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { normalizeOrders } from '@/lib/orders/normalize'
import { projectFarmerOrders } from '@/lib/orders/farmer-view'
import type { Order } from '@/types/orders'

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const supabase = await createClient()
  let farmerId: string | null = null
  let query = supabase
    .from('orders')
    .select(`
      id,
      order_reference,
      buyer_id,
      status,
      total_amount,
      logistics_cost,
      logistics_savings,
      intermediary_savings,
      delivery_address,
      delivery_lat,
      delivery_lng,
      estimated_delivery_date,
      notes,
      created_at,
      updated_at,
      buyers(name),
      order_items(
        id,
        order_id,
        product_id,
        farmer_id,
        quantity,
        unit,
        price_per_unit,
        subtotal,
        created_at,
        farmers(name),
        products(name,variety)
      )
    `)

  if (identity.role === 'buyer') {
    const { data: buyerId, error } = await supabase.rpc('current_buyer_profile_id')
    if (error) {
      console.error('Failed to resolve buyer profile for order history:', {
        code: error.code,
        message: error.message,
      })
      return NextResponse.json({ error: 'Failed to load buyer profile' }, { status: 500 })
    }
    if (!buyerId) {
      return NextResponse.json({ error: 'Customer profile not found' }, { status: 403 })
    }
    query = query.eq('buyer_id', buyerId)
  } else if (identity.role === 'farmer') {
    const { data, error } = await supabase.rpc('current_farmer_profile_id')
    if (error) {
      console.error('Failed to resolve farmer profile for order history:', {
        code: error.code,
        message: error.message,
      })
      return NextResponse.json({ error: 'Failed to load farmer profile' }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json({ error: 'Farmer profile not found' }, { status: 403 })
    }
    farmerId = data
    const { data: allocations, error: allocationsError } = await supabase
      .from('order_items')
      .select('order_id')
      .eq('farmer_id', farmerId)
    if (allocationsError) {
      console.error('Failed to fetch farmer order allocations:', {
        code: allocationsError.code,
        message: allocationsError.message,
      })
      return NextResponse.json({ error: 'Failed to load your order allocations' }, { status: 500 })
    }
    const orderIds = Array.from(new Set((allocations ?? []).map((row) => row.order_id)))
    if (orderIds.length === 0) return NextResponse.json([])

    query = supabase
      .from('orders')
      .select(`
        id,
        order_reference,
        buyer_id,
        status,
        total_amount,
        logistics_cost,
        logistics_savings,
        intermediary_savings,
        delivery_address,
        delivery_lat,
        delivery_lng,
        estimated_delivery_date,
        notes,
        created_at,
        updated_at,
        buyers(name),
        order_items(
          id,
          order_id,
          product_id,
          farmer_id,
          quantity,
          unit,
          price_per_unit,
          subtotal,
          created_at,
          farmers(name),
          products(name,variety)
        )
      `)
      .in('id', orderIds)
  }

  const { data, error } = await query.order('created_at', { ascending: false })
  if (error) {
    console.error('Failed to fetch orders:', {
      code: error.code,
      message: error.message,
    })
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 })
  }
  try {
    const orders = normalizeOrders(data)
    const orderIds = orders.map((order) => order.id)
    if (orderIds.length === 0) return NextResponse.json([])

    const [allocationResult, historyResult] = await Promise.all([
      supabase
        .from('order_supplier_allocations')
        .select('order_id,farmer_id,status')
        .in('order_id', orderIds),
      supabase
        .from('order_status_history')
        .select('id,order_id,farmer_id,from_status,to_status,actor_id,actor_role,changed_at,notes')
        .in('order_id', orderIds)
        .order('changed_at', { ascending: true }),
    ])
    if (allocationResult.error) {
      console.error('Failed to fetch supplier allocation statuses:', {
        code: allocationResult.error.code,
        message: allocationResult.error.message,
      })
      return NextResponse.json({ error: 'Failed to load order fulfillment statuses' }, { status: 500 })
    }
    if (historyResult.error) {
      console.error('Failed to fetch order lifecycle history:', {
        code: historyResult.error.code,
        message: historyResult.error.message,
      })
      return NextResponse.json({ error: 'Failed to load order lifecycle history' }, { status: 500 })
    }

    const allocationStatus = new Map(
      (allocationResult.data ?? []).map((allocation) => [
        `${allocation.order_id}:${allocation.farmer_id}`,
        allocation.status,
      ]),
    )
    const historyByOrder = new Map<string, unknown[]>()
    for (const event of historyResult.data ?? []) {
      const history = historyByOrder.get(event.order_id) ?? []
      history.push(event)
      historyByOrder.set(event.order_id, history)
    }
    const enrichedOrders = normalizeOrders(orders.map((order) => ({
      ...order,
      items: order.items.map((item) => ({
        ...item,
        fulfillment_status: allocationStatus.get(`${order.id}:${item.farmer_id}`) as typeof item.fulfillment_status,
      })),
      lifecycle_history: historyByOrder.get(order.id) ?? [],
    })))
    if (!farmerId) return NextResponse.json(enrichedOrders)

    const { data: capabilities, error: capabilitiesError } = await supabase.rpc(
      'current_farmer_order_capabilities',
      { p_order_ids: orderIds },
    )
    if (capabilitiesError) {
      console.error('Failed to load farmer order capabilities:', {
        code: capabilitiesError.code,
        message: capabilitiesError.message,
      })
      return NextResponse.json({ error: 'Failed to load order status permissions' }, { status: 500 })
    }
    const statusCapability = new Map<string, boolean>()
    for (const capability of (capabilities ?? []) as Array<{ order_id: string; can_update_status: boolean }>) {
      statusCapability.set(capability.order_id, capability.can_update_status)
    }
    const farmerOrders = projectFarmerOrders(enrichedOrders, farmerId, statusCapability)
    const { data: verificationLocations, error: locationError } = await supabase.rpc(
      'get_marketplace_farmer_verification_points',
      { p_order_ids: farmerOrders.map((order) => order.id) },
    )
    if (locationError) {
      console.error('Failed to load this farmer’s verification-point assignments:', {
        code: locationError.code,
        message: locationError.message,
      })
      return NextResponse.json({ error: 'Failed to load your verification locations' }, { status: 500 })
    }
    if (!Array.isArray(verificationLocations)) {
      return NextResponse.json({ error: 'Your verification locations have an invalid format' }, { status: 500 })
    }
    const pointByOrder = new Map<string, NonNullable<Order['items'][number]['verification_point']>>()
    for (const value of verificationLocations) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
      const location = value as Record<string, unknown>
      const point = location.verification_point
      if (typeof location.order_id !== 'string'
        || typeof point !== 'object' || point === null || Array.isArray(point)) continue
      const pointRecord = point as Record<string, unknown>
      if (typeof pointRecord.name !== 'string' || typeof pointRecord.address !== 'string') continue
      const lat = typeof pointRecord.location_lat === 'number' ? pointRecord.location_lat : Number.NaN
      const lng = typeof pointRecord.location_lng === 'number' ? pointRecord.location_lng : Number.NaN
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) continue
      pointByOrder.set(location.order_id, {
        name: pointRecord.name,
        address: pointRecord.address,
        location_lat: lat,
        location_lng: lng,
      })
    }
    return NextResponse.json(farmerOrders.map((order) => ({
      ...order,
      items: order.items.map((item) => ({
        ...item,
        verification_point: pointByOrder.get(order.id) ?? null,
      })),
    })))
  } catch (normalizationError) {
    console.error('Failed to map order history response:', {
      message: normalizationError instanceof Error ? normalizationError.message : 'Invalid order response',
    })
    return NextResponse.json({ error: 'Failed to load order history' }, { status: 500 })
  }
}
