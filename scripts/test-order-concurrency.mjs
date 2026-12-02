import { createClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'
import { validateSupabaseTestTarget } from './lib/hosted-test-target.mjs'

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const demoPassword = process.env.DEMO_TEST_PASSWORD

if (!supabaseUrl || !anonKey || !serviceRoleKey || !demoPassword || demoPassword.length < 12) {
  throw new Error('Set a Supabase URL, anon key, service-role key, and a DEMO_TEST_PASSWORD of at least 12 characters.')
}

validateSupabaseTestTarget(supabaseUrl)

const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

async function signIn(email) {
  const client = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: demoPassword,
  })
  if (error) throw error
  if (!data.user) throw new Error(`Failed to authenticate demo buyer ${email}.`)
  return client
}

const testId = randomUUID()
let productId
let buyerTotals = []

try {
  const [buyer1, buyer2, farmer] = await Promise.all([
    signIn('buyer1@demo.com'),
    signIn('buyer2@demo.com'),
    service
      .from('users')
      .select('id')
      .eq('email', 'farmer1@demo.com')
      .single()
      .then(async ({ data, error }) => {
        if (error) throw error
        const result = await service
          .from('farmers')
          .select('id')
          .eq('user_id', data.id)
          .single()
        if (result.error) throw result.error
        return result.data
      }),
  ])
  const [buyer1Auth, buyer2Auth] = await Promise.all([
    buyer1.auth.getUser(),
    buyer2.auth.getUser(),
  ])
  if (buyer1Auth.error) throw buyer1Auth.error
  if (buyer2Auth.error) throw buyer2Auth.error
  if (!buyer1Auth.data.user || !buyer2Auth.data.user) {
    throw new Error('Both demo buyer Auth sessions must be valid.')
  }

  const { data: publicUsers, error: publicUsersError } = await service
    .from('users')
    .select('id,email,role')
    .in('email', ['buyer1@demo.com', 'buyer2@demo.com'])
  if (publicUsersError) throw publicUsersError
  const buyerUserByEmail = new Map(publicUsers.map(user => [user.email, user]))
  if (
    buyerUserByEmail.get('buyer1@demo.com')?.id !== buyer1Auth.data.user.id
    || buyerUserByEmail.get('buyer1@demo.com')?.role !== 'buyer'
    || buyerUserByEmail.get('buyer2@demo.com')?.id !== buyer2Auth.data.user.id
    || buyerUserByEmail.get('buyer2@demo.com')?.role !== 'buyer'
  ) {
    throw new Error('Demo buyer Auth identities must match their public.users rows before testing.')
  }

  const { data: buyers, error: buyersError } = await service
    .from('buyers')
    .select('id,total_orders')
    .in('user_id', [buyer1Auth.data.user.id, buyer2Auth.data.user.id])
  if (buyersError) throw buyersError
  if (buyers.length !== 2) {
    throw new Error('Both linked demo buyer profiles must exist before testing.')
  }
  buyerTotals = buyers.map(({ id, total_orders }) => ({ id, total_orders }))

  const { data: product, error: productError } = await service
    .from('products')
    .insert({
      farmer_id: farmer.id,
      name: `Concurrency test ${testId}`,
      category: 'Test',
      variety: 'Test',
      quantity: 1,
      unit: 'kg',
      price_per_unit: 1,
      availability_date: new Date().toISOString().slice(0, 10),
      is_available: true,
      quality_grade: 'A',
      min_order_quantity: 1,
      availability_manually_disabled: false,
    })
    .select('id')
    .single()
  if (productError) throw productError
  productId = product.id

  const results = await Promise.all([
    buyer1.rpc('create_marketplace_order', {
      p_items: [{ product_id: productId, quantity: 1 }],
      p_delivery_address: null,
      p_delivery_lat: null,
      p_delivery_lng: null,
      p_notes: 'Concurrent final-stock test',
      p_idempotency_key: `concurrency-${testId}-buyer1`,
    }),
    buyer2.rpc('create_marketplace_order', {
      p_items: [{ product_id: productId, quantity: 1 }],
      p_delivery_address: null,
      p_delivery_lat: null,
      p_delivery_lng: null,
      p_notes: 'Concurrent final-stock test',
      p_idempotency_key: `concurrency-${testId}-buyer2`,
    }),
  ])

  const successes = results.filter(result => !result.error)
  const failures = results.filter(result => result.error)
  if (successes.length !== 1 || failures.length !== 1) {
    throw new Error(`Expected exactly one successful purchase and one rejected purchase; got ${successes.length} successes and ${failures.length} failures.`)
  }
  if (!/INSUFFICIENT_STOCK|PRODUCT_UNAVAILABLE/.test(failures[0].error.message)) {
    throw failures[0].error
  }

  const [{ data: finalProduct, error: finalProductError }, { data: items, error: itemError }] =
    await Promise.all([
      service.from('products').select('quantity').eq('id', productId).single(),
      service.from('order_items').select('id').eq('product_id', productId),
    ])
  if (finalProductError) throw finalProductError
  if (itemError) throw itemError
  if (finalProduct.quantity !== 0 || items.length !== 1) {
    throw new Error('Concurrent final-stock orders oversold inventory or created an unexpected number of order items.')
  }

  console.log('Concurrency test passed: exactly one buyer received the final unit.')
} finally {
  if (productId) {
    const { data: orderItems, error: lookupError } = await service
      .from('order_items')
      .select('order_id')
      .eq('product_id', productId)
    if (lookupError) throw lookupError

    const orderIds = [...new Set((orderItems || []).map(item => item.order_id))]
    if (orderIds.length) {
      const { error: notificationDeleteError } = await service
        .from('notifications')
        .delete()
        .in('related_order_id', orderIds)
      if (notificationDeleteError) throw notificationDeleteError

      const { error: orderDeleteError } = await service
        .from('orders')
        .delete()
        .in('id', orderIds)
      if (orderDeleteError) throw orderDeleteError
    }

    for (const buyer of buyerTotals) {
      const { error: buyerUpdateError } = await service
        .from('buyers')
        .update({ total_orders: buyer.total_orders })
        .eq('id', buyer.id)
      if (buyerUpdateError) throw buyerUpdateError
    }

    const { error: productDeleteError } = await service
      .from('products')
      .delete()
      .eq('id', productId)
    if (productDeleteError) throw productDeleteError
  }
}
