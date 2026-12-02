import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServerClient } from '@supabase/ssr'

const expectedProjectRef = 'btcfpfmiyuwqkxltimin'
const appUrl = process.env.AGRIBRIDGE_SIGNOFF_APP_URL || 'http://127.0.0.1:3000'
const accounts = {
  farmer: 'farmer1@demo.com',
  buyer: 'buyer1@demo.com',
  admin: 'admin@demo.com',
}

function readLocalEnvironment() {
  const contents = readFileSync('.env.local', 'utf8')
  return Object.fromEntries(contents.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!match) return []
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    return [[match[1], value]]
  }))
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message)
}

async function signIn(role, email, password, supabaseUrl, anonKey) {
  const cookieJar = new Map()
  const supabase = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => cookies.forEach(({ name, value }) => cookieJar.set(name, value)),
    },
  })
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  requireCondition(!error && data.user, `${role} demo login failed (${error?.code || 'no user'}).`)
  return {
    supabase,
    cookie: [...cookieJar].map(([name, value]) => `${name}=${value}`).join('; '),
    userId: data.user.id,
  }
}

async function request(session, path, options = {}) {
  const response = await fetch(new URL(path, appUrl), {
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      cookie: session.cookie,
      ...options.headers,
    },
  })
  const contentType = response.headers.get('content-type') || ''
  const payload = contentType.includes('application/json')
    ? await response.json()
    : await response.text()
  return { status: response.status, payload, headers: response.headers }
}

function assertStatus(result, expected, step) {
  const detail = result.payload && typeof result.payload === 'object'
    ? result.payload.error
    : null
  requireCondition(result.status === expected,
    `${step} returned HTTP ${result.status}; expected ${expected}.${detail ? ` ${detail}` : ''}`)
}

async function requireSuccessful(result, step, expected = 200) {
  assertStatus(result, expected, step)
  requireCondition(result.payload && typeof result.payload === 'object'
    && !result.payload.error,
  `${step} returned an invalid response.`)
  return result.payload
}

async function postJson(session, path, body, step, expected = 200) {
  const result = await request(session, path, { method: 'POST', body: JSON.stringify(body) })
  return requireSuccessful(result, step, expected)
}

async function persistedRow(query, step) {
  const { data, error } = await query
  requireCondition(!error, `${step} could not be read back (${error?.code || 'query error'}).`)
  requireCondition(data, `${step} was not found after the write.`)
  return data
}

const environment = readLocalEnvironment()
const supabaseUrl = environment.NEXT_PUBLIC_SUPABASE_URL || environment.SUPABASE_URL
const anonKey = environment.NEXT_PUBLIC_SUPABASE_ANON_KEY
const password = environment.DEMO_TEST_PASSWORD
requireCondition(process.env.AGRIBRIDGE_APPROVE_NONPROD_WRITES === expectedProjectRef,
  'Set AGRIBRIDGE_APPROVE_NONPROD_WRITES to the approved development project ref before running.')
requireCondition(supabaseUrl && new URL(supabaseUrl).hostname.startsWith(`${expectedProjectRef}.`),
  'The configured Supabase project does not match the approved development project.')
requireCondition(anonKey && password, 'The local Supabase anon key or demo password is missing.')
requireCondition(new URL(appUrl).hostname === '127.0.0.1' || new URL(appUrl).hostname === 'localhost',
  'The workflow may call only the local AgriBridge application.')

const tag = process.env.AGRIBRIDGE_SIGNOFF_RESUME_TAG
  || `SIGNOFF-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
const resumeProductId = process.env.AGRIBRIDGE_SIGNOFF_RESUME_PRODUCT_ID || null
requireCondition((resumeProductId === null) === (process.env.AGRIBRIDGE_SIGNOFF_RESUME_TAG === undefined),
  'Resume mode requires both AGRIBRIDGE_SIGNOFF_RESUME_TAG and AGRIBRIDGE_SIGNOFF_RESUME_PRODUCT_ID.')
requireCondition(/^SIGNOFF-[A-Za-z0-9-]+$/.test(tag),
  'The sign-off tag must use the SIGNOFF- prefix and contain only letters, numbers, and hyphens.')
if (resumeProductId) {
  requireCondition(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resumeProductId),
    'The resume product id must be a UUID.')
}
const results = { tag, changedRecordsAreRetained: true, steps: [] }
let productId = resumeProductId
let orderId = null

function record(step, details = {}) {
  results.steps.push({ step, ...details })
  console.log(JSON.stringify({ step, ...details }))
}

try {
  const [farmer, buyer, admin] = await Promise.all([
    signIn('farmer', accounts.farmer, password, supabaseUrl, anonKey),
    signIn('buyer', accounts.buyer, password, supabaseUrl, anonKey),
    signIn('admin', accounts.admin, password, supabaseUrl, anonKey),
  ])
  record('authenticated-demo-roles', { farmer: true, buyer: true, admin: true })

  const farmerProfile = await requireSuccessful(await request(farmer, '/api/profile/farmer'), 'Farmer profile')
  const buyerProfile = await requireSuccessful(await request(buyer, '/api/profile/buyer'), 'Buyer profile')
  requireCondition(farmerProfile.verification_status === 'verified'
    && farmerProfile.location_lat !== null && farmerProfile.location_lng !== null,
  'The selected farmer must be verified and have pickup coordinates.')
  requireCondition(Number.isFinite(buyerProfile.location_lat) && Number.isFinite(buyerProfile.location_lng),
    'The selected buyer must have delivery coordinates.')

  const verificationPointsResult = await request(admin, '/api/logistics/verification-points')
  const verificationPoints = await requireSuccessful(verificationPointsResult, 'Verification-point lookup')
  requireCondition(Array.isArray(verificationPoints), 'Verification-point response was invalid.')
  record('verification-configuration', {
    activePoints: verificationPoints.filter((point) => point.is_active).length,
    method: 'farmer-pickup coordinates; no verification point will be created or changed',
  })

  const imageBytes = readFileSync('public/images/carrots.jpg')
  const makeProductForm = (action, extra = {}) => {
    const form = new FormData()
    form.set('product', JSON.stringify({
      action,
      name: 'Carrots',
      category: 'Vegetables',
      variety: tag,
      quantity: action === 'add' ? 25 : undefined,
      unit: 'kg',
      price_per_unit: 40,
      min_order_quantity: 1,
      quality_grade: 'A',
      description: `Retained hosted sign-off test record ${tag}`,
      ...(action === 'update' ? extra : {}),
    }))
    form.set('file', new Blob([imageBytes], { type: 'image/jpeg' }), `${tag}.jpg`)
    return form
  }

  let product
  let originalImageUrl
  if (resumeProductId) {
    product = await persistedRow(
      farmer.supabase.from('products')
        .select('id,name,variety,quantity,unit,price_per_unit,image_url,updated_at,description')
        .eq('id', resumeProductId).maybeSingle(),
      'Retained partial-run product',
    )
    requireCondition(product.name === 'Carrots' && product.variety === tag
      && product.quantity === 25 && product.description?.includes(tag) && product.image_url,
    'The resume product does not match the retained, uniquely tagged partial-run listing.')
    originalImageUrl = product.image_url
    record('resumed-retained-test-product', { productId, imageAlreadyUploaded: true })
  } else {
    const created = await requireSuccessful(await request(farmer, '/api/inventory', {
      method: 'POST',
      body: makeProductForm('add'),
    }), 'Farmer product creation and image upload')
    productId = created.item?.id
    requireCondition(typeof productId === 'string' && created.item.image_url,
      'Product creation did not return an image-backed listing.')
    originalImageUrl = created.item.image_url
    product = await persistedRow(
      farmer.supabase.from('products')
        .select('id,name,variety,quantity,unit,price_per_unit,image_url,updated_at')
        .eq('id', productId).maybeSingle(),
      'Initial product listing',
    )
    record('product-created-and-persisted', { productId, initialQuantity: product.quantity, imageUploaded: true })
  }
  product = await persistedRow(
    farmer.supabase.from('products')
      .select('id,name,variety,quantity,unit,price_per_unit,image_url,updated_at')
      .eq('id', productId).maybeSingle(),
    'Initial product listing',
  )
  requireCondition(product.quantity === 25 && product.image_url === originalImageUrl,
    'Initial product database values did not match the created listing.')
  await requireSuccessful(await request(farmer, '/api/inventory', {
    method: 'POST',
    body: JSON.stringify({
      action: 'update',
      product_id: productId,
      name: 'Carrots',
      expected_updated_at: product.updated_at,
      quantity: 20,
      price_per_unit: 42,
      description: `Edited retained test listing ${tag}`,
    }),
  }), 'Farmer stock and listing update')
  product = await persistedRow(
    farmer.supabase.from('products')
      .select('id,quantity,price_per_unit,image_url,updated_at')
      .eq('id', productId).maybeSingle(),
    'Edited product listing',
  )
  requireCondition(product.quantity === 20 && Number(product.price_per_unit) === 42
    && product.image_url === originalImageUrl,
  'Product stock, price, or original image did not persist correctly.')
  record('product-edited-and-stock-persisted', { quantity: product.quantity, pricePerUnit: Number(product.price_per_unit) })

  const marketplace = await requireSuccessful(await request(buyer, '/api/inventory'), 'Buyer marketplace inventory')
  requireCondition(Array.isArray(marketplace)
    && marketplace.some((item) => item.id === productId && item.quantity === 20),
  'Buyer marketplace did not return the new test listing.')
  const matching = await postJson(buyer, '/api/matching/find-suppliers', {
    product_name: 'Carrots',
    unit: 'kg',
    required_quantity: 2,
    max_price: 50,
    buyer_location: { lat: buyerProfile.location_lat, lng: buyerProfile.location_lng },
  }, 'Buyer supplier matching')
  requireCondition(Array.isArray(matching.matches)
    && matching.matches.some((match) => match.product_id === productId),
  'Supplier matching did not include the test listing.')
  record('buyer-marketplace-and-matching', { listingVisible: true, matchingFoundTestProduct: true })

  const createdOrder = await postJson(buyer, '/api/orders/create', {
    items: [{ product_id: productId, quantity: 2 }],
    idempotency_key: `${tag}-order`,
    delivery_address: buyerProfile.address || `Test delivery ${tag}`,
    delivery_lat: buyerProfile.location_lat,
    delivery_lng: buyerProfile.location_lng,
    notes: `Retained hosted sign-off workflow ${tag}`,
  }, 'Buyer order creation', 200)
  orderId = createdOrder.id
  requireCondition(typeof orderId === 'string', 'Order creation did not return its persisted id.')
  const order = await persistedRow(
    buyer.supabase.from('orders')
      .select('id,status,buyer_id,total_amount')
      .eq('id', orderId).maybeSingle(),
    'Created order',
  )
  const items = await persistedRow(
    buyer.supabase.from('order_items')
      .select('id,order_id,product_id,quantity,unit,price_per_unit')
      .eq('order_id', orderId),
    'Created order allocation',
  )
  const orderItem = Array.isArray(items) ? items[0] : null
  requireCondition(order.status === 'pending' && Array.isArray(items)
    && items.length === 1 && orderItem.product_id === productId && orderItem.quantity === 2,
  'Persisted order does not match the requested product allocation.')
  let snapshot = await persistedRow(
    buyer.supabase.from('order_quality_evidence_snapshots')
      .select('order_item_id,product_id,original_image_url,evidence_status,snapshot_source')
      .eq('order_item_id', orderItem.id).maybeSingle(),
    'Order-time product image evidence snapshot',
  )
  requireCondition(snapshot.original_image_url === originalImageUrl,
    'The order-time image snapshot does not match the original listing image.')
  product = await persistedRow(
    farmer.supabase.from('products').select('quantity,updated_at').eq('id', productId).maybeSingle(),
    'Stock after order',
  )
  requireCondition(product.quantity === 18, 'The database did not deduct the ordered quantity from stock.')
  record('order-and-stock-deduction-persisted', {
    orderId,
    orderItemId: orderItem.id,
    status: order.status,
    quantityOrdered: orderItem.quantity,
    remainingStock: product.quantity,
    originalImageSnapshotted: true,
  })

  await requireSuccessful(await request(farmer, '/api/inventory', {
    method: 'POST',
    body: makeProductForm('update', {
      product_id: productId,
      expected_updated_at: product.updated_at,
      price_per_unit: 42,
      description: `Edited retained test listing ${tag}`,
    }),
  }), 'Post-order image replacement')
  product = await persistedRow(
    farmer.supabase.from('products')
      .select('id,quantity,image_url,updated_at')
      .eq('id', productId).maybeSingle(),
    'Product after image replacement',
  )
  requireCondition(product.image_url && product.image_url !== originalImageUrl
    && product.quantity === 18,
  'Replacement image or stock did not persist as expected.')
  snapshot = await persistedRow(
    buyer.supabase.from('order_quality_evidence_snapshots')
      .select('original_image_url')
      .eq('order_item_id', orderItem.id).maybeSingle(),
    'Immutable order-time image after replacement',
  )
  requireCondition(snapshot.original_image_url === originalImageUrl,
    'Replacing the current listing image modified the historical order snapshot.')
  const originalImageResponse = await fetch(originalImageUrl, { method: 'HEAD', redirect: 'manual' })
  requireCondition(originalImageResponse.status === 200,
    'The original public image object was not retained after replacement.')
  const forbiddenDelete = await request(farmer, '/api/inventory', {
    method: 'POST',
    body: JSON.stringify({ action: 'delete', product_id: productId }),
  })
  assertStatus(forbiddenDelete, 409, 'Farmer deletion of an ordered product')
  record('historical-image-retention-and-farmer-delete-block', {
    originalImageStillPublic: true,
    historicalUrlUnchanged: true,
    farmerDeleteStatus: forbiddenDelete.status,
  })

  const matchingAfterEdit = await postJson(buyer, '/api/matching/find-suppliers', {
    product_name: 'Carrots',
    unit: 'kg',
    required_quantity: 2,
    max_price: 50,
    buyer_location: { lat: buyerProfile.location_lat, lng: buyerProfile.location_lng },
  }, 'Supplier matching after image replacement')
  requireCondition(matchingAfterEdit.matches.some((match) => match.product_id === productId),
    'Supplier matching lost the test listing after image replacement.')

  for (const status of ['confirmed', 'processing', 'ready_for_pickup']) {
    await postJson(farmer, '/api/orders/update-status', {
      order_id: orderId,
      status,
      notes: `${tag}: ${status}`,
    }, `Farmer order transition to ${status}`)
  }
  const allocation = await persistedRow(
    farmer.supabase.from('order_supplier_allocations')
      .select('order_id,farmer_id,status')
      .eq('order_id', orderId).eq('farmer_id', farmerProfile.id).maybeSingle(),
    'Farmer allocation readiness',
  )
  requireCondition(allocation.status === 'ready_for_pickup',
    'Farmer allocation did not persist as ready for pickup.')
  record('farmer-confirm-processing-readiness', { allocationStatus: allocation.status })

  const earlyDispatch = await request(admin, '/api/orders/dispatch', {
    method: 'POST',
    body: JSON.stringify({ order_id: orderId, vehicle_capacity_kg: 100 }),
  })
  assertStatus(earlyDispatch, 409, 'Dispatch before physical verification')
  const tooSmallDispatch = await request(admin, '/api/orders/dispatch', {
    method: 'POST',
    body: JSON.stringify({ order_id: orderId, vehicle_capacity_kg: 1 }),
  })
  assertStatus(tooSmallDispatch, 409, 'Dispatch above vehicle capacity')
  record('mandatory-verification-and-capacity-enforcement', {
    dispatchBeforeVerification: earlyDispatch.status,
    undersizedVehicleCapacity: tooSmallDispatch.status,
  })

  const verificationForm = new FormData()
  verificationForm.set('order_id', orderId)
  verificationForm.set('order_item_id', orderItem.id)
  verificationForm.set('decision', 'approved')
  verificationForm.set('observed_product_name', 'Carrots')
  verificationForm.set('identity_matches', 'true')
  verificationForm.set('measured_quantity', String(orderItem.quantity))
  verificationForm.set('manual_quality_notes', `API-level manual inspection simulation ${tag}; not a real physical inspection.`)
  verificationForm.set('remarks', `Synthetic hosted sign-off evidence ${tag}; no physical inspection occurred.`)
  verificationForm.set('location_type', 'farmer_pickup')
  verificationForm.set('device_lat', String(farmerProfile.location_lat))
  verificationForm.set('device_lng', String(farmerProfile.location_lng))
  verificationForm.set('file', new Blob([imageBytes], { type: 'image/jpeg' }), `${tag}-inspection.jpg`)
  const verification = await requireSuccessful(await request(admin, '/api/logistics/verifications', {
    method: 'POST',
    body: verificationForm,
  }), 'API-level simulated consignment verification', 201)
  const verificationId = verification.verification_id || verification.id
  requireCondition(typeof verificationId === 'string', 'Verification write returned no verification identifier.')
  record('api-level-simulated-physical-verification', {
    verificationId,
    realWorldInspectionPerformed: false,
  })

  const verificationRead = await requireSuccessful(
    await request(buyer, `/api/logistics/verifications?order_id=${encodeURIComponent(orderId)}`),
    'Buyer verification history',
  )
  const verificationItems = verificationRead.items
  requireCondition(Array.isArray(verificationItems)
    && verificationItems.some((item) => item.latest_verification?.id === verificationId),
  'Buyer could not retrieve the persisted verification.')

  const signedEvidence = await request(buyer,
    `/api/logistics/verification-evidence?order_id=${encodeURIComponent(orderId)}&verification_id=${encodeURIComponent(verificationId)}`,
    { redirect: 'manual' },
  )
  assertStatus(signedEvidence, 302, 'Private verification evidence retrieval')
  const signedUrl = signedEvidence.headers.get('location')
  requireCondition(signedUrl, 'Private evidence retrieval did not return an authorized signed URL.')
  const privateImage = await fetch(signedUrl, { redirect: 'manual' })
  requireCondition(privateImage.status === 200,
    'The authorized signed verification evidence URL could not retrieve its object.')
  record('persisted-verification-and-private-evidence-retrieval', {
    buyerCanReadVerification: true,
    signedEvidenceStatus: privateImage.status,
    signedUrlValuePrinted: false,
  })

  const routePlan = await postJson(admin, '/api/ai/route-optimization', {
    order_id: orderId,
    vehicle_capacity_kg: 100,
  }, 'Administrator route generation')
  requireCondition(Array.isArray(routePlan.stops) && routePlan.stops.length >= 2,
    'Generated route did not contain pickup and delivery stops.')
  record('route-generated-and-capacity-validated', {
    stopCount: routePlan.stops.length,
    capacityStatus: routePlan.capacity_status || null,
    totalLoadKg: routePlan.total_load_kg ?? null,
  })

  const dispatch = await postJson(admin, '/api/orders/dispatch', {
    order_id: orderId,
    vehicle_capacity_kg: 100,
    notes: `Retained hosted sign-off dispatch ${tag}; API simulated verification.`,
  }, 'Administrator dispatch')
  requireCondition(dispatch.status === 'shipped' || dispatch.status === 'delivered',
    'Dispatch response did not confirm the shipped status.')
  const dispatchedOrder = await persistedRow(
    buyer.supabase.from('orders').select('id,status')
      .eq('id', orderId).maybeSingle(),
    'Dispatched order state',
  )
  requireCondition(dispatchedOrder.status === 'shipped',
    'Dispatch did not persist the shipped order status.')
  const historicalRoute = await requireSuccessful(
    await request(buyer, `/api/ai/route-optimization?order_id=${encodeURIComponent(orderId)}`),
    'Buyer historical route retrieval',
  )
  requireCondition(historicalRoute.historical === true && Array.isArray(historicalRoute.stops),
    'Buyer historical route did not return the saved dispatch snapshot.')
  record('dispatch-and-historical-route-persisted', {
    routeId: dispatch.route_id || null,
    persistedStatus: dispatchedOrder.status,
    historicalRouteRetrieved: true,
    stopCount: historicalRoute.stops.length,
  })

  await postJson(buyer, '/api/orders/update-status', {
    order_id: orderId,
    status: 'delivered',
    notes: `${tag}: buyer confirmed receipt`,
  }, 'Buyer delivery confirmation')
  const deliveredOrder = await persistedRow(
    buyer.supabase.from('orders').select('id,status')
      .eq('id', orderId).maybeSingle(),
    'Buyer delivery confirmation',
  )
  requireCondition(deliveredOrder.status === 'delivered',
    'Buyer delivery confirmation did not persist.')
  const deliveredRoute = await requireSuccessful(
    await request(buyer, `/api/ai/route-optimization?order_id=${encodeURIComponent(orderId)}`),
    'Post-delivery historical route retrieval',
  )
  requireCondition(deliveredRoute.historical === true,
    'The route snapshot was not retrievable after delivery confirmation.')
  record('buyer-delivery-and-final-persisted-state', {
    finalStatus: deliveredOrder.status,
    routeStillHistorical: true,
  })

  results.status = 'PASS'
} catch (error) {
  results.status = 'PARTIAL_OR_FAILED'
  results.error = error instanceof Error ? error.message : 'Unknown workflow failure'
} finally {
  results.productId = productId
  results.orderId = orderId
  console.log(JSON.stringify({ final: results }, null, 2))
}

if (results.status !== 'PASS') process.exitCode = 1
