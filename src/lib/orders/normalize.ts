import type { Order, OrderItem, OrderLifecycleEvent, OrderStatus } from '@/types/orders'

type JsonRecord = Record<string, unknown>

const orderStatuses: OrderStatus[] = [
  'pending',
  'confirmed',
  'processing',
  'ready_for_pickup',
  'shipped',
  'delivered',
  'cancelled',
  'rejected',
]

function asRecord(value: unknown, field: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid order response: ${field} must be an object`)
  }
  return value as JsonRecord
}

function requiredString(record: JsonRecord, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Invalid order response: ${field} must be a non-empty string`)
  }
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function requiredNumber(record: JsonRecord, field: string): number {
  const value = record[field]
  const numberValue = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(numberValue)) {
    throw new Error(`Invalid order response: ${field} must be a finite number`)
  }
  return numberValue
}

function nullableNumber(record: JsonRecord, field: string): number | null {
  const value = record[field]
  if (value === null || value === undefined) return null
  return requiredNumber(record, field)
}

function relatedRecord(value: unknown): JsonRecord | undefined {
  const relation = Array.isArray(value) ? value[0] : value
  return typeof relation === 'object' && relation !== null && !Array.isArray(relation)
    ? relation as JsonRecord
    : undefined
}

function normalizeItem(value: unknown): OrderItem {
  const item = asRecord(value, 'order_items[]')
  const farmer = relatedRecord(item.farmers)
  const product = relatedRecord(item.products)
  const result: OrderItem = {
    id: requiredString(item, 'id'),
    order_id: requiredString(item, 'order_id'),
    product_id: requiredString(item, 'product_id'),
    farmer_id: requiredString(item, 'farmer_id'),
    farmer_name: optionalString(item.farmer_name) ?? optionalString(farmer?.name) ?? '',
    product_name: optionalString(item.product_name) ?? optionalString(product?.name) ?? '',
    product_variety: optionalString(item.product_variety) ?? optionalString(product?.variety) ?? '',
    quantity: requiredNumber(item, 'quantity'),
    unit: requiredString(item, 'unit'),
    price_per_unit: requiredNumber(item, 'price_per_unit'),
    subtotal: requiredNumber(item, 'subtotal'),
    created_at: requiredString(item, 'created_at'),
  }
  const fulfillmentStatus = optionalString(item.fulfillment_status)
  if (fulfillmentStatus !== undefined) {
    if (!orderStatuses.includes(fulfillmentStatus as OrderStatus)) {
      throw new Error('Invalid order response: fulfillment_status is not recognized')
    }
    result.fulfillment_status = fulfillmentStatus as OrderStatus
  }
  return result
}

function normalizeLifecycleEvent(value: unknown): OrderLifecycleEvent {
  const event = asRecord(value, 'lifecycle_history[]')
  const fromStatus = optionalString(event.from_status)
  const toStatus = requiredString(event, 'to_status')
  const actorRole = optionalString(event.actor_role)
  if (fromStatus && !orderStatuses.includes(fromStatus as OrderStatus)) {
    throw new Error('Invalid order response: lifecycle from_status is not recognized')
  }
  if (!orderStatuses.includes(toStatus as OrderStatus)) {
    throw new Error('Invalid order response: lifecycle to_status is not recognized')
  }
  if (actorRole && !['farmer', 'buyer', 'admin'].includes(actorRole)) {
    throw new Error('Invalid order response: lifecycle actor_role is not recognized')
  }

  const notes = event.notes === null || typeof event.notes === 'string' ? event.notes : undefined
  return {
    id: requiredString(event, 'id'),
    order_id: requiredString(event, 'order_id'),
    farmer_id: optionalString(event.farmer_id) ?? null,
    from_status: (fromStatus as OrderStatus | undefined) ?? null,
    to_status: toStatus as OrderStatus,
    actor_id: optionalString(event.actor_id) ?? null,
    actor_role: (actorRole as OrderLifecycleEvent['actor_role']) ?? null,
    changed_at: requiredString(event, 'changed_at'),
    ...(notes !== undefined ? { notes } : {}),
  }
}

function normalizeOrder(value: unknown): Order {
  const row = asRecord(value, 'orders[]')
  const buyer = relatedRecord(row.buyers)
  const status = requiredString(row, 'status')
  if (!orderStatuses.includes(status as OrderStatus)) {
    throw new Error('Invalid order response: status is not recognized')
  }
  const rawItems = row.order_items ?? row.items
  if (rawItems !== null && rawItems !== undefined && !Array.isArray(rawItems)) {
    throw new Error('Invalid order response: items must be an array')
  }

  const order: Order = {
    id: requiredString(row, 'id'),
    buyer_id: requiredString(row, 'buyer_id'),
    buyer_name: optionalString(row.buyer_name) ?? optionalString(buyer?.name) ?? '',
    status: status as OrderStatus,
    total_amount: requiredNumber(row, 'total_amount'),
    logistics_cost: nullableNumber(row, 'logistics_cost') ?? 0,
    logistics_savings: nullableNumber(row, 'logistics_savings') ?? 0,
    intermediary_savings: nullableNumber(row, 'intermediary_savings'),
    created_at: requiredString(row, 'created_at'),
    updated_at: requiredString(row, 'updated_at'),
    items: Array.isArray(rawItems) ? rawItems.map(normalizeItem) : [],
  }

  const orderReference = optionalString(row.order_reference)
  if (orderReference !== undefined) order.order_reference = orderReference
  if (Array.isArray(row.lifecycle_history)) {
    order.lifecycle_history = row.lifecycle_history.map(normalizeLifecycleEvent)
  }

  const deliveryAddress = optionalString(row.delivery_address)
  const notes = optionalString(row.notes)
  if (deliveryAddress !== undefined) order.delivery_address = deliveryAddress
  if (notes !== undefined) order.notes = notes

  const deliveryLat = nullableNumber(row, 'delivery_lat')
  const deliveryLng = nullableNumber(row, 'delivery_lng')
  if (deliveryLat !== null) order.delivery_lat = deliveryLat
  if (deliveryLng !== null) order.delivery_lng = deliveryLng

  const estimatedDeliveryDate = optionalString(row.estimated_delivery_date)
  if (estimatedDeliveryDate !== undefined) order.estimated_delivery_date = estimatedDeliveryDate
  return order
}

export function normalizeOrders(payload: unknown): Order[] {
  if (!Array.isArray(payload)) {
    throw new Error('Invalid order response: expected an array')
  }
  return payload.map(normalizeOrder)
}
