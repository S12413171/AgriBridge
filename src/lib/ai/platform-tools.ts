import 'server-only'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { TrustedRole } from '@/lib/auth/server'
import { getCropSearchTerm, type PlatformToolName } from './assistant-scope'
import type { PlatformResultField, PlatformResultRecord } from './types'

const numericValue = z.union([
  z.number(),
  z.string().regex(/^-?\d+(?:\.\d+)?$/),
]).transform(Number).refine(Number.isFinite)

const productRelation = z.union([
  z.object({ name: z.string(), variety: z.string().nullable().optional() }),
  z.array(z.object({ name: z.string(), variety: z.string().nullable().optional() })),
]).nullable().optional()

const productRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  variety: z.string().nullable(),
  quantity: numericValue,
  unit: z.string().min(1),
  price_per_unit: numericValue,
  min_order_quantity: numericValue,
  is_available: z.boolean(),
  availability_date: z.string().nullable(),
  quality_grade: z.string().nullable(),
})

const orderRelation = z.union([
  z.object({
    order_reference: z.string(),
    status: z.string(),
    estimated_delivery_date: z.string().nullable(),
    created_at: z.string(),
  }),
  z.array(z.object({
    order_reference: z.string(),
    status: z.string(),
    estimated_delivery_date: z.string().nullable(),
    created_at: z.string(),
  })),
])

const orderItemSchema = z.object({
  order_id: z.string().uuid(),
  quantity: numericValue,
  unit: z.string(),
  subtotal: numericValue,
  orders: orderRelation,
  products: productRelation,
})

const farmerSalesItemSchema = z.object({
  order_id: z.string().uuid(),
  subtotal: numericValue,
  orders: orderRelation,
})

const buyerOrderItemSchema = z.object({
  quantity: numericValue,
  unit: z.string(),
  subtotal: numericValue,
  products: productRelation,
})

const buyerOrderSchema = z.object({
  id: z.string().uuid(),
  order_reference: z.string(),
  status: z.string(),
  total_amount: numericValue,
  estimated_delivery_date: z.string().nullable(),
  created_at: z.string(),
  order_items: z.array(buyerOrderItemSchema).nullable().optional(),
})

const qualityRowSchema = z.object({
  product_id: z.string().uuid(),
  detected_count: z.number().int().nonnegative(),
  fresh_count: z.number().int().nonnegative(),
  defective_count: z.number().int().nonnegative(),
  visible_freshness_percentage: numericValue.nullable(),
  assessed_at: z.string(),
  products: productRelation,
})

const adminOverviewSchema = z.object({
  statistics: z.object({
    farmer_count: z.number().int().nonnegative(),
    pending_farmer_verifications: z.number().int().nonnegative(),
    verified_farmers: z.number().int().nonnegative(),
    rejected_farmers: z.number().int().nonnegative(),
    available_products: z.number().int().nonnegative(),
    order_count: z.number().int().nonnegative(),
    pending_orders: z.number().int().nonnegative(),
    ready_for_pickup_orders: z.number().int().nonnegative(),
    dispatch_ready_orders: z.number().int().nonnegative(),
  }).strict(),
  pending_farmers: z.array(z.object({
    name: z.string(),
    type: z.string().nullable(),
    verification_status: z.string(),
    created_at: z.string(),
  }).strict()),
  pending_consignments: z.array(z.object({
    order_reference: z.string(),
    product_name: z.string(),
    farmer_name: z.string(),
    allocation_status: z.string().nullable(),
    verification_decision: z.string().nullable(),
    verified_at: z.string().nullable(),
  }).strict()),
  dispatch_ready_orders: z.array(z.object({
    order_reference: z.string(),
    item_count: z.number().int().nonnegative(),
    supplier_count: z.number().int().nonnegative(),
    created_at: z.string(),
  }).strict()),
}).strict()

export class AssistantPlatformToolError extends Error {
  constructor(
    readonly category: 'authorization' | 'profile' | 'query' | 'result' | 'migration',
    message: string,
  ) {
    super(message)
    this.name = 'AssistantPlatformToolError'
  }
}

export interface PlatformToolEvidence {
  evidenceId: string
  title: string
  summary: string
  retrievedAt: string
  records: readonly PlatformResultRecord[]
  hasData: boolean
}

function parseRows<T extends z.ZodTypeAny>(schema: T, data: unknown, label: string): z.output<T>[] {
  const parsed = z.array(schema).safeParse(data)
  if (!parsed.success) {
    throw new AssistantPlatformToolError('result', `The ${label} query returned an invalid shape.`)
  }
  return parsed.data
}

function oneRelation<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

function fields(...items: PlatformResultField[]): PlatformResultField[] {
  return items
}

function record(label: string, value: PlatformResultField[]): PlatformResultRecord {
  return { label, fields: value }
}

function createEvidence(
  tool: PlatformToolName,
  title: string,
  summary: string,
  records: PlatformResultRecord[],
): PlatformToolEvidence {
  return {
    evidenceId: `live:${tool}`,
    title,
    summary,
    retrievedAt: new Date().toISOString(),
    records,
    hasData: records.length > 0,
  }
}

async function getProfileId(
  supabase: SupabaseClient,
  role: 'farmer' | 'buyer',
): Promise<string> {
  const { data, error } = await supabase.rpc(
    role === 'farmer' ? 'current_farmer_profile_id' : 'current_buyer_profile_id',
  )
  if (error) {
    throw new AssistantPlatformToolError('profile', `Unable to resolve the current ${role} profile.`)
  }
  const profileId = z.string().uuid().safeParse(data)
  if (!profileId.success) {
    throw new AssistantPlatformToolError('profile', `The current ${role} profile is unavailable.`)
  }
  return profileId.data
}

async function farmerInventory(
  supabase: SupabaseClient,
  question: string,
): Promise<PlatformToolEvidence> {
  const farmerId = await getProfileId(supabase, 'farmer')
  let query = supabase
    .from('products')
    .select('id,name,variety,quantity,unit,price_per_unit,min_order_quantity,is_available,availability_date,quality_grade')
    .eq('farmer_id', farmerId)
    .order('updated_at', { ascending: false })
    .limit(20)
  const crop = getCropSearchTerm(question)
  if (crop) query = query.ilike('name', `%${crop}%`)
  const { data, error } = await query
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load your product listings.')
  const products = parseRows(productRowSchema, data, 'farmer inventory')
  const records = products.map((product) => record(product.name, fields(
    { name: 'Variety', value: product.variety },
    { name: 'Available quantity', value: `${product.quantity} ${product.unit}` },
    { name: 'Price per unit (INR)', value: product.price_per_unit },
    { name: 'Minimum order quantity', value: `${product.min_order_quantity} ${product.unit}` },
    { name: 'Availability', value: product.is_available ? 'listed' : 'not listed' },
    { name: 'Available from', value: product.availability_date },
    { name: 'Quality grade', value: product.quality_grade },
  )))
  return createEvidence(
    'farmer_inventory',
    'Your product listings and inventory',
    `${products.length} matching product listing(s) from your own farmer profile.`,
    records,
  )
}

async function farmerOrders(supabase: SupabaseClient): Promise<PlatformToolEvidence> {
  const farmerId = await getProfileId(supabase, 'farmer')
  const { data, error } = await supabase
    .from('order_items')
    .select('order_id,quantity,unit,subtotal,orders!inner(order_reference,status,estimated_delivery_date,created_at),products(name,variety)')
    .eq('farmer_id', farmerId)
    .order('created_at', { ascending: false })
    .limit(40)
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load your incoming orders.')
  const items = parseRows(orderItemSchema, data, 'farmer orders')
  const byOrder = new Map<string, {
    reference: string
    status: string
    estimatedDelivery: string | null
    createdAt: string
    items: Array<{ name: string; quantity: number; unit: string }>
  }>()
  for (const item of items) {
    const order = oneRelation(item.orders)
    if (!order) throw new AssistantPlatformToolError('result', 'An order row is missing its order summary.')
    const current = byOrder.get(item.order_id) ?? {
      reference: order.order_reference,
      status: order.status,
      estimatedDelivery: order.estimated_delivery_date,
      createdAt: order.created_at,
      items: [],
    }
    const product = oneRelation(item.products)
    current.items.push({
      name: product?.name ?? 'Produce item',
      quantity: item.quantity,
      unit: item.unit,
    })
    byOrder.set(item.order_id, current)
  }
  const records = [...byOrder.values()].slice(0, 15).map((order) => record(order.reference, fields(
    { name: 'Status', value: order.status },
    { name: 'Items', value: order.items.map((item) => `${item.name}: ${item.quantity} ${item.unit}`).join('; ') },
    { name: 'Estimated delivery', value: order.estimatedDelivery },
    { name: 'Created', value: order.createdAt },
  )))
  return createEvidence(
    'farmer_orders',
    'Your incoming orders',
    `${records.length} order(s) containing your own product allocations.`,
    records,
  )
}

async function farmerQuality(supabase: SupabaseClient): Promise<PlatformToolEvidence> {
  const farmerId = await getProfileId(supabase, 'farmer')
  const { data, error } = await supabase
    .from('product_quality_assessments')
    .select('product_id,detected_count,fresh_count,defective_count,visible_freshness_percentage,assessed_at,products(name,variety)')
    .eq('farmer_id', farmerId)
    .order('assessed_at', { ascending: false })
    .limit(15)
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load your quality assessment summaries.')
  const assessments = parseRows(qualityRowSchema, data, 'farmer quality')
  const records = assessments.map((assessment) => record(
    oneRelation(assessment.products)?.name ?? 'Product assessment',
    fields(
      { name: 'Detected items', value: assessment.detected_count },
      { name: 'Fresh items', value: assessment.fresh_count },
      { name: 'Defective items', value: assessment.defective_count },
      { name: 'Visible freshness', value: assessment.visible_freshness_percentage },
      { name: 'Assessed at', value: assessment.assessed_at },
    ),
  ))
  return createEvidence(
    'farmer_quality',
    'Your product quality assessment summaries',
    `${records.length} recent assessment summary/ies. Visual assessment is not a food-safety certification.`,
    records,
  )
}

async function farmerSales(supabase: SupabaseClient): Promise<PlatformToolEvidence> {
  const farmerId = await getProfileId(supabase, 'farmer')
  const { data, error } = await supabase
    .from('order_items')
    .select('order_id,subtotal,orders!inner(order_reference,status,estimated_delivery_date,created_at),products(name,variety)')
    .eq('farmer_id', farmerId)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load your sales summary.')
  const items = parseRows(farmerSalesItemSchema, data, 'farmer sales')
  const delivered = items.filter((item) => oneRelation(item.orders)?.status === 'delivered')
  const deliveredSubtotal = delivered.reduce((sum, item) => sum + item.subtotal, 0)
  const distinctDeliveredOrders = new Set(delivered.map((item) => item.order_id)).size
  const records = items.length === 0 ? [] : [
    record('Recorded sales summary', fields(
      { name: 'Gross delivered item subtotals (INR)', value: Math.round(deliveredSubtotal * 100) / 100 },
      { name: 'Delivered orders', value: distinctDeliveredOrders },
      { name: 'Order-item records checked', value: items.length },
      { name: 'Limit note', value: 'Based on the latest 100 visible order-item records; this is not a payout or net-earnings ledger.' },
    )),
  ]
  return createEvidence(
    'farmer_sales',
    'Your recorded sales summary',
    'Gross delivered sales are summed from your own order-item subtotals; no payout ledger is exposed to this read-only assistant.',
    records,
  )
}

async function buyerMarketplace(
  supabase: SupabaseClient,
  question: string,
): Promise<PlatformToolEvidence> {
  await getProfileId(supabase, 'buyer')
  let query = supabase
    .from('products')
    .select('id,name,variety,quantity,unit,price_per_unit,min_order_quantity,is_available,availability_date,quality_grade')
    .eq('is_available', true)
    .gt('quantity', 0)
    .order('availability_date', { ascending: true })
    .limit(20)
  const crop = getCropSearchTerm(question)
  if (crop) query = query.ilike('name', `%${crop}%`)
  const { data, error } = await query
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load currently listed marketplace products.')
  const products = parseRows(productRowSchema, data, 'buyer marketplace')
  const records = products.map((product) => record(product.name, fields(
    { name: 'Variety', value: product.variety },
    { name: 'Available quantity', value: `${product.quantity} ${product.unit}` },
    { name: 'Price per unit (INR)', value: product.price_per_unit },
    { name: 'Minimum order quantity', value: `${product.min_order_quantity} ${product.unit}` },
    { name: 'Available from', value: product.availability_date },
    { name: 'Quality grade', value: product.quality_grade },
  )))
  return createEvidence(
    'buyer_marketplace',
    'Currently available marketplace products',
    `${products.length} currently listed product(s); prices and stock are live values at retrieval time.`,
    records,
  )
}

async function buyerOrders(supabase: SupabaseClient): Promise<{
  evidence: PlatformToolEvidence
  orderRows: z.output<typeof buyerOrderSchema>[]
}> {
  const buyerId = await getProfileId(supabase, 'buyer')
  const { data, error } = await supabase
    .from('orders')
    .select('id,order_reference,status,total_amount,estimated_delivery_date,created_at,order_items(quantity,unit,subtotal,products(name,variety))')
    .eq('buyer_id', buyerId)
    .order('created_at', { ascending: false })
    .limit(15)
  if (error) throw new AssistantPlatformToolError('query', 'Unable to load your orders.')
  const orderRows = parseRows(buyerOrderSchema, data, 'buyer orders')
  const records = orderRows.map((order) => record(order.order_reference, fields(
    { name: 'Status', value: order.status },
    { name: 'Order total (INR)', value: order.total_amount },
    {
      name: 'Items',
      value: (order.order_items ?? []).map((item) => {
        const product = oneRelation(item.products)
        return `${product?.name ?? 'Produce item'}: ${item.quantity} ${item.unit}`
      }).join('; '),
    },
    { name: 'Estimated delivery', value: order.estimated_delivery_date },
    { name: 'Created', value: order.created_at },
  )))
  return {
    evidence: createEvidence(
      'buyer_orders',
      'Your orders',
      `${orderRows.length} recent order(s) from your own buyer profile.`,
      records,
    ),
    orderRows,
  }
}

function extractOrderReference(question: string): string | null {
  return question.match(/\b[A-Z0-9]{2,12}-[A-Z0-9-]{4,24}\b/i)?.[0] ?? null
}

async function buyerDispatch(
  supabase: SupabaseClient,
  question: string,
): Promise<PlatformToolEvidence> {
  const { orderRows } = await buyerOrders(supabase)
  const requestedReference = extractOrderReference(question)
  const order = requestedReference
    ? orderRows.find((candidate) => candidate.order_reference.toLowerCase() === requestedReference.toLowerCase())
    : orderRows.find((candidate) => ['shipped', 'delivered'].includes(candidate.status))
  if (!order) {
    return createEvidence(
      'buyer_dispatch',
      'Your historical dispatch information',
      requestedReference
        ? 'No matching order from your own account is visible in the recent-order window.'
        : 'No recently shipped or delivered order is available for historical dispatch lookup.',
      [],
    )
  }
  if (!['shipped', 'delivered'].includes(order.status)) {
    return createEvidence(
      'buyer_dispatch',
      'Your historical dispatch information',
      'A saved dispatch route is available only after the order has shipped.',
      [],
    )
  }
  const { data, error } = await supabase.rpc('get_marketplace_dispatch_route_snapshot', {
    p_order_id: order.id,
  })
  if (error) {
    throw new AssistantPlatformToolError('query', 'Unable to load the authorized dispatch snapshot for this order.')
  }
  const snapshot = z.object({
    route_data: z.record(z.string(), z.unknown()).nullable(),
    dispatch_confirmed_at: z.string().nullable(),
    vehicle_capacity_kg: numericValue.nullable(),
  }).safeParse(data)
  if (!snapshot.success) {
    throw new AssistantPlatformToolError('result', 'The dispatch snapshot returned an invalid shape.')
  }
  const stops = snapshot.data.route_data?.stops
  const stopTypes = Array.isArray(stops)
    ? stops.flatMap((stop) => {
      if (typeof stop !== 'object' || stop === null || Array.isArray(stop)) return []
      const type = (stop as Record<string, unknown>).type
      return type === 'pickup' || type === 'delivery' || type === 'verification' ? [type] : []
    })
    : []
  return createEvidence(
    'buyer_dispatch',
    'Your historical dispatch information',
    'This order is authorized by the buyer-scoped dispatch snapshot RPC.',
    [record(order.order_reference, fields(
      { name: 'Status', value: order.status },
      { name: 'Dispatch confirmed at', value: snapshot.data.dispatch_confirmed_at },
      { name: 'Estimated delivery', value: order.estimated_delivery_date },
      { name: 'Saved route stop count', value: stopTypes.length },
      { name: 'Saved stop types', value: stopTypes.join(', ') },
      { name: 'Vehicle capacity (kg)', value: snapshot.data.vehicle_capacity_kg },
    ))],
  )
}

function buyerMatchingExplanation(): PlatformToolEvidence {
  return createEvidence(
    'buyer_matching_explanation',
    'How supplier matching works',
    'The existing matcher filters for matching product name and unit, active availability, minimum-order feasibility, and any supplied price, quality, and distance limits. It scores eligible matches using quantity, price, proximity, quality, availability, and farmer reliability, and may choose a multi-supplier combination. Distance uses straight-line coordinates; it is not the dispatch road route.',
    [record('Existing supplier-matching functionality', fields(
      { name: 'Eligibility filters', value: 'Product/unit, availability, minimum order, and any requested price, grade, or distance limits.' },
      { name: 'Scoring factors', value: 'Quantity, price, proximity, quality, availability, and farmer reliability.' },
      { name: 'Distance limitation', value: 'Straight-line estimate; dispatch routing uses separate road-network logic.' },
      { name: 'Live search performed', value: false },
    ))],
  )
}

async function adminOverview(supabase: SupabaseClient): Promise<PlatformToolEvidence> {
  const { data, error } = await supabase.rpc('assistant_admin_operational_overview', { p_limit: 10 })
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new AssistantPlatformToolError('migration', 'Administrator assistant summaries require owner-approved migration 019.')
    }
    throw new AssistantPlatformToolError('query', 'Unable to load authorized administrator summaries.')
  }
  const parsed = adminOverviewSchema.safeParse(data)
  if (!parsed.success) throw new AssistantPlatformToolError('result', 'Administrator summaries returned an invalid shape.')
  const overview = parsed.data
  const statistics = overview.statistics
  const records: PlatformResultRecord[] = [
    record('Database-backed platform statistics', fields(
      { name: 'Farmers', value: statistics.farmer_count },
      { name: 'Pending farmer verifications', value: statistics.pending_farmer_verifications },
      { name: 'Verified farmers', value: statistics.verified_farmers },
      { name: 'Rejected farmers', value: statistics.rejected_farmers },
      { name: 'Available products', value: statistics.available_products },
      { name: 'Orders', value: statistics.order_count },
      { name: 'Pending orders', value: statistics.pending_orders },
      { name: 'Ready-for-pickup orders', value: statistics.ready_for_pickup_orders },
      { name: 'Dispatch-ready orders', value: statistics.dispatch_ready_orders },
    )),
    ...overview.pending_farmers.map((farmer) => record(farmer.name, fields(
      { name: 'Profile type', value: farmer.type },
      { name: 'Verification status', value: farmer.verification_status },
      { name: 'Registered', value: farmer.created_at },
    ))),
    ...overview.pending_consignments.map((item) => record(item.order_reference, fields(
      { name: 'Product', value: item.product_name },
      { name: 'Farmer', value: item.farmer_name },
      { name: 'Allocation status', value: item.allocation_status },
      { name: 'Latest verification decision', value: item.verification_decision },
      { name: 'Verified at', value: item.verified_at },
    ))),
    ...overview.dispatch_ready_orders.map((order) => record(order.order_reference, fields(
      { name: 'Dispatch-ready items', value: order.item_count },
      { name: 'Suppliers', value: order.supplier_count },
      { name: 'Created', value: order.created_at },
    ))),
  ]
  return createEvidence(
    'admin_overview',
    'Authorized administrator operational summary',
    'Counts and bounded verification/dispatch summaries are read from the database through the admin-only migration 019 RPC.',
    records,
  )
}

export async function executePlatformTool(
  supabase: SupabaseClient,
  role: TrustedRole,
  tool: PlatformToolName,
  question: string,
): Promise<PlatformToolEvidence> {
  if (tool.startsWith('farmer_') && role !== 'farmer') {
    throw new AssistantPlatformToolError('authorization', 'This live-data capability is not available for your role.')
  }
  if (tool.startsWith('buyer_') && role !== 'buyer') {
    throw new AssistantPlatformToolError('authorization', 'This live-data capability is not available for your role.')
  }
  if (tool.startsWith('admin_') && role !== 'admin') {
    throw new AssistantPlatformToolError('authorization', 'This live-data capability is not available for your role.')
  }

  switch (tool) {
    case 'farmer_inventory':
      return farmerInventory(supabase, question)
    case 'farmer_orders':
      return farmerOrders(supabase)
    case 'farmer_quality':
      return farmerQuality(supabase)
    case 'farmer_sales':
      return farmerSales(supabase)
    case 'buyer_marketplace':
      return buyerMarketplace(supabase, question)
    case 'buyer_orders': {
      const result = await buyerOrders(supabase)
      return result.evidence
    }
    case 'buyer_dispatch':
      return buyerDispatch(supabase, question)
    case 'buyer_matching_explanation':
      return buyerMatchingExplanation()
    case 'admin_overview':
      return adminOverview(supabase)
  }
}
