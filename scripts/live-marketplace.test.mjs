import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/lib/marketplace/catalog.ts', import.meta.url), 'utf8')
const orderSource = await readFile(new URL('../src/lib/orders/normalize.ts', import.meta.url), 'utf8')
const [marketplacePage, matchingPage, matchingResults, createOrderRoute] = await Promise.all([
  readFile(new URL('../src/app/marketplace/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/buyer/matching/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/marketplace/matching-results.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/app/api/orders/create/route.ts', import.meta.url), 'utf8'),
])
const authPathsSource = await readFile(new URL('../src/lib/auth/paths.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
})
const catalog = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const { outputText: orderOutput } = ts.transpileModule(orderSource, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
})
const orders = await import(`data:text/javascript;base64,${Buffer.from(orderOutput).toString('base64')}`)
const { outputText: authPathsOutput } = ts.transpileModule(authPathsSource, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
})
const authPaths = await import(`data:text/javascript;base64,${Buffer.from(authPathsOutput).toString('base64')}`)

const product = (overrides = {}) => ({
  id: '30000000-0000-4000-8000-000000000001',
  farmer_id: '10000000-0000-4000-8000-000000000001',
  name: 'Tomatoes',
  category: 'Vegetables',
  variety: 'Roma',
  quantity: 500,
  unit: 'kg',
  price_per_unit: 25,
  harvest_date: '2026-09-10',
  availability_date: '2026-09-13',
  is_available: true,
  quality_grade: 'A',
  description: 'Fresh tomatoes',
  image_url: null,
  min_order_quantity: 50,
  supplier: null,
  ...overrides,
})

test('preserves actual product and farmer UUIDs and null supplier/image values', () => {
  const [record] = catalog.parseMarketplaceProducts([product()])
  assert.equal(record.id, '30000000-0000-4000-8000-000000000001')
  assert.equal(record.farmer_id, '10000000-0000-4000-8000-000000000001')
  assert.equal(record.quantity, 500)
  assert.equal(record.image_url, null)
  assert.equal(record.supplier, null)
  assert.equal(catalog.getMarketplaceImageUrl(record.image_url, '/images/commodity-placeholder.svg'), '/images/commodity-placeholder.svg')
})

test('distinguishes available, depleted, unavailable, and below-minimum stock', () => {
  assert.equal(catalog.getProductAvailability(product()), 'available')
  assert.equal(catalog.getProductAvailability(product({ quantity: 0 })), 'depleted')
  assert.equal(catalog.getProductAvailability(product({ is_available: false })), 'unavailable')
  assert.equal(catalog.getProductAvailability(product({ quantity: 20 })), 'below_minimum')
})

test('only permits integer orders between the live minimum and available quantity', () => {
  const listing = product()
  assert.equal(catalog.canOrderQuantity(listing, 50), true)
  assert.equal(catalog.canOrderQuantity(listing, 500), true)
  assert.equal(catalog.canOrderQuantity(listing, 49), false)
  assert.equal(catalog.canOrderQuantity(listing, 501), false)
  assert.equal(catalog.canOrderQuantity(listing, 50.5), false)
  assert.equal(catalog.canOrderQuantity(product({ is_available: false }), 50), false)
})

test('search, category, availability, supplier filters, and sorting use live records', () => {
  const records = [
    product(),
    product({
      id: '30000000-0000-4000-8000-000000000002',
      farmer_id: '10000000-0000-4000-8000-000000000002',
      name: 'Onions',
      category: 'Vegetables',
      quantity: 400,
      price_per_unit: 18,
      supplier: { name: 'Supplier Two', rating: 4.8, location_lat: null, location_lng: null },
    }),
    product({
      id: '30000000-0000-4000-8000-000000000003',
      category: 'Tubers',
      quantity: 0,
    }),
  ]
  const filters = {
    query: 'supplier two',
    category: 'Vegetables',
    commodity: 'all',
    supplierId: '10000000-0000-4000-8000-000000000002',
    availability: 'available',
    minimumQuantity: null,
    maximumPrice: null,
    qualityGrade: 'all',
    sortBy: 'price_asc',
  }

  assert.deepEqual(
    catalog.filterMarketplaceProducts(records, filters).map(item => item.id),
    ['30000000-0000-4000-8000-000000000002']
  )
})

test('statistics sum only available stock and count actual farmer IDs', () => {
  const stats = catalog.getMarketplaceStats([
    product(),
    product({ id: 'another-listing', quantity: 200 }),
    product({ id: 'unavailable-listing', farmer_id: 'farmer-3', quantity: 100, is_available: false }),
  ])
  assert.equal(stats.productCount, 3)
  assert.equal(stats.supplierCount, 2)
  assert.deepEqual(stats.availableQuantityByUnit, { kg: 700 })
})

test('rejects failed or malformed inventory payloads instead of producing demo data', () => {
  assert.throws(() => catalog.parseMarketplaceProducts({ error: 'unavailable' }), /must be an array/)
  assert.throws(() => catalog.parseMarketplaceProducts([{}]), /invalid shape/)
})

test('parses only genuine, internally consistent quality assessment summaries', () => {
  const assessment = {
    detected_count: 2,
    fresh_count: 1,
    defective_count: 1,
    visible_freshness_percentage: 50,
    detections: [{
      class_id: 0,
      class_name: 'defected_Potato',
      vegetable: 'potato',
      condition: 'defective',
      confidence: 0.91,
      bounding_box: { x1: 1, y1: 2, x2: 10, y2: 20 },
    }],
    model_version: 'best.pt',
    assessed_at: '2026-09-13T10:00:00Z',
  }
  const [record] = catalog.parseMarketplaceProducts([product({ quality_assessment: assessment })])
  assert.equal(record.quality_assessment?.detected_count, 2)
  assert.equal(record.quality_assessment?.detections[0].vegetable, 'potato')
  const [invalidRecord] = catalog.parseMarketplaceProducts([product({
    quality_assessment: { ...assessment, fresh_count: 2 },
  })])
  assert.equal(invalidRecord.quality_assessment, null)
})

test('maps Supabase order_items relations to actual dashboard items without inventing savings', () => {
  const [order] = orders.normalizeOrders([{
    id: '40000000-0000-4000-8000-000000000001',
    buyer_id: '20000000-0000-4000-8000-000000000001',
    status: 'pending',
    total_amount: 1250,
    logistics_cost: 0,
    logistics_savings: 0,
    intermediary_savings: null,
    created_at: '2026-09-13T10:00:00Z',
    updated_at: '2026-09-13T10:00:00Z',
    buyers: { name: 'Actual Buyer' },
    order_items: [{
      id: '41000000-0000-4000-8000-000000000001',
      order_id: '40000000-0000-4000-8000-000000000001',
      product_id: '30000000-0000-4000-8000-000000000001',
      farmer_id: '10000000-0000-4000-8000-000000000001',
      quantity: 50,
      unit: 'kg',
      price_per_unit: 25,
      subtotal: 1250,
      created_at: '2026-09-13T10:00:00Z',
      farmers: { name: 'Actual Supplier' },
      products: { name: 'Actual Tomatoes', variety: 'Roma' },
    }],
  }])

  assert.equal(order.items.length, 1)
  assert.equal(order.items[0].product_id, '30000000-0000-4000-8000-000000000001')
  assert.equal(order.items[0].farmer_name, 'Actual Supplier')
  assert.equal(order.items[0].product_name, 'Actual Tomatoes')
  assert.equal(order.items[0].quantity, 50)
  assert.equal(order.items[0].unit, 'kg')
  assert.equal(order.intermediary_savings, null)

  const [normalizedAgain] = orders.normalizeOrders([order])
  assert.equal(normalizedAgain.buyer_name, 'Actual Buyer')
  assert.deepEqual(normalizedAgain.items, order.items)
})

test('rejects malformed order history instead of returning synthetic records', () => {
  assert.throws(() => orders.normalizeOrders({ error: 'unavailable' }), /expected an array/)
  assert.throws(() => orders.normalizeOrders([{ id: 'bad', status: 'pending' }]), /buyer_id/)
})

test('marketplace and both matching flows submit actual product IDs through the shared atomic order API', () => {
  for (const sourceText of [marketplacePage, matchingPage, matchingResults]) {
    assert.match(sourceText, /fetch\('\/api\/orders\/create'/)
    assert.match(sourceText, /product_id:\s*(?:product\.id|match\.product_id)/)
    assert.match(sourceText, /idempotency_key:/)
  }
  assert.match(createOrderRoute, /supabase\.rpc\('create_marketplace_order'/)
  assert.match(createOrderRoute, /orderErrorResponse\(error\.message \|\| ''\)/)
  assert.doesNotMatch(createOrderRoute, /NextResponse\.json\(\{\s*error:\s*error\.message/)
})

test('marketplace sign-in preserves a validated purchasing intent without creating an order', () => {
  const productId = '30000000-0000-4000-8000-000000000001'
  assert.match(marketplacePage, /router\.push\(`\/login\?next=\$\{encodeURIComponent\(purchasePath\)\}`\)/)
  assert.match(marketplacePage, /purchase=\$\{encodeURIComponent\(product\.id\)\}&quantity=\$\{quantity\}/)
  assert.match(marketplacePage, /canOrderQuantity\(product, quantity\)/)
  assert.match(marketplacePage, /handledPurchaseIntent/)
  assert.match(marketplacePage, /orderSubmission\.current/)
  assert.match(marketplacePage, /authLoading \|\| \(user !== null && !isVerifiedBuyer\)/)
  assert.equal(authPaths.rolePostLoginPath('farmer', '/farmer/products?create=1'), '/farmer/products?create=1')
  assert.equal(
    authPaths.rolePostLoginPath('buyer', `/marketplace?purchase=${productId}&quantity=50`),
    `/marketplace?purchase=${productId}&quantity=50`,
  )
  assert.equal(
    authPaths.rolePostLoginPath('admin', '/admin/dashboard?tab=users'),
    '/admin/dashboard?tab=users',
  )
  assert.equal(authPaths.rolePostLoginPath('farmer'), '/farmer/dashboard')
  assert.equal(authPaths.rolePostLoginPath('buyer'), '/buyer/dashboard')
  assert.equal(authPaths.rolePostLoginPath('admin'), '/admin/dashboard')
  assert.equal(
    authPaths.rolePostLoginPath('farmer', '/admin/dashboard'),
    '/farmer/dashboard',
  )
  assert.equal(
    authPaths.rolePostLoginPath('buyer', 'https://example.com/marketplace'),
    '/buyer/dashboard',
  )
  assert.equal(
    authPaths.rolePostLoginPath('buyer', `/marketplace?purchase=${productId}&quantity=1e2`),
    '/buyer/dashboard',
  )
  assert.match(createOrderRoute, /identity\.role !== 'buyer'/)
})
