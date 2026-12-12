import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadTypeScript(relativePath, aliases = {}) {
  const filename = resolve(root, relativePath)
  const source = readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const compiledModule = { exports: {} }
  const localRequire = createRequire(filename)
  const resolveImport = (specifier) =>
    Object.prototype.hasOwnProperty.call(aliases, specifier) ? aliases[specifier] : localRequire(specifier)
  const execute = new Function('module', 'exports', 'require', output)
  execute(compiledModule, compiledModule.exports, resolveImport)
  return compiledModule.exports
}

const crops = loadTypeScript('src/lib/crops.ts')
const orderView = loadTypeScript('src/lib/orders/farmer-view.ts')
const productImages = loadTypeScript('src/lib/inventory/images.ts')
const uploadLimits = loadTypeScript('src/lib/http/upload-limits.ts')
const boundedForms = loadTypeScript('src/lib/http/bounded-form-data.ts', {
  './upload-limits': uploadLimits,
})
const authorization = loadTypeScript('src/lib/auth/authorization.ts')
const qualityIdentity = loadTypeScript('src/lib/quality/identity.ts', {
  '@/lib/crops': crops,
})
const qualityTypes = loadTypeScript('src/types/quality.ts', {
  '../lib/quality/identity': qualityIdentity,
})
const assessmentProof = loadTypeScript('src/lib/quality/proof.ts', {
  '@/types/quality': qualityTypes,
  './identity': qualityIdentity,
})
const qualityMigration = readFileSync(
  resolve(root, 'supabase/migrations/012_product_images_quality_and_farmer_order_views.sql'),
  'utf8',
)

test('predefined and custom crop names normalize; invalid custom names reject', () => {
  assert.equal(crops.normalizeCropName(' tomatoes '), 'Tomatoes')
  assert.equal(crops.normalizeCropName('  dragon   fruit '), 'Dragon Fruit')
  assert.throws(() => crops.normalizeCropName(' \t '))
  assert.throws(() => crops.normalizeCropName('x'.repeat(101)))
})

test('YOLO vegetable suggestions cover supported crops and mismatch detection', () => {
  assert.equal(crops.mapDetectedVegetableToCrop('fresh_tomato'), null)
  assert.equal(crops.mapDetectedVegetableToCrop('tomato'), 'Tomatoes')
  assert.equal(crops.mapDetectedVegetableToCrop('bitter gourd'), 'Bitter Gourd')
  assert.equal(crops.assessmentCropMatches('Tomatoes', 'tomato'), true)
  assert.equal(crops.assessmentCropMatches('Potatoes', 'tomato'), false)
})

test('farmer order projection exposes own multi-supplier allocation and value only', () => {
  const orders = [{
    id: 'order-1',
    buyer_id: 'buyer-1',
    buyer_name: 'Buyer',
    status: 'pending',
    total_amount: 999,
    logistics_cost: 20,
    logistics_savings: 5,
    intermediary_savings: 3,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    items: [
      { id: 'a', order_id: 'order-1', product_id: 'p1', farmer_id: 'farmer-a', farmer_name: '', product_name: 'Potatoes', product_variety: '', quantity: 2, unit: 'kg', price_per_unit: 25, subtotal: 50, created_at: '2026-01-01' },
      { id: 'b', order_id: 'order-1', product_id: 'p2', farmer_id: 'farmer-b', farmer_name: '', product_name: 'Tomatoes', product_variety: '', quantity: 7, unit: 'kg', price_per_unit: 30, subtotal: 210, created_at: '2026-01-01' },
    ],
  }]
  const result = orderView.projectFarmerOrders(orders, 'farmer-a', new Map([['order-1', false]]))
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].items.map((item) => item.farmer_id), ['farmer-a'])
  assert.equal(result[0].total_amount, 50)
  assert.equal(result[0].allocated_total, 50)
  assert.equal(result[0].can_update_status, false)
  assert.deepEqual(orderView.projectFarmerOrders(orders, 'unrelated-farmer', new Map()), [])
})

test('image uploads require matching image signatures and storage paths stay bucket-scoped', () => {
  assert.equal(productImages.getUploadedImageExtension('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff])), 'jpg')
  assert.equal(productImages.getUploadedImageExtension('image/png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png')
  assert.equal(productImages.getUploadedImageExtension('image/webp', Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
  ])), 'webp')
  assert.equal(productImages.getUploadedImageExtension('image/png', Uint8Array.from([0xff, 0xd8, 0xff])), null)
  assert.equal(productImages.getProductImageStoragePath('https://example.test/storage/v1/object/public/agribridge-products/farmer-1/product%20a/produce.jpg'), 'farmer-1/product a/produce.jpg')
  assert.equal(productImages.getProductImageStoragePath('https://example.test/other-bucket/file.jpg'), null)
})

test('only verified authenticated farmers may manage inventory', () => {
  assert.equal(authorization.canManageFarmerInventory(null), false)
  assert.equal(authorization.canManageFarmerInventory({ role: 'buyer', isVerified: true }), false)
  assert.equal(authorization.canManageFarmerInventory({ role: 'farmer', isVerified: false }), false)
  assert.equal(authorization.canManageFarmerInventory({ role: 'farmer', isVerified: true }), true)
})

test('multipart listing bodies are bounded and parsed from the capped stream', async () => {
  const tooLarge = new Request('https://agribridge.test/api/inventory', {
    method: 'POST',
    headers: { 'content-length': '2048' },
    body: 'oversized',
  })
  const rejected = await boundedForms.readBoundedFormData(tooLarge, 100, 0)
  assert.equal(rejected.status, 413)

  const form = new FormData()
  form.set('product', '{"action":"add"}')
  const valid = await boundedForms.readBoundedFormData(
    new Request('https://agribridge.test/api/inventory', { method: 'POST', body: form }),
    1024,
  )
  assert.equal(valid.status, null)
  assert.equal(valid.formData.get('product'), '{"action":"add"}')
})

test('assessment proof is bound to the authenticated user and exact image bytes', () => {
  const previousToken = process.env.QUALITY_SERVICE_TOKEN
  process.env.QUALITY_SERVICE_TOKEN = 'local-workflow-test-token-with-at-least-32-bytes'
  const image = Uint8Array.from([1, 2, 3, 4])
  const result = {
    model_version: 'test-model',
    detected_vegetables: ['Tomato'],
    detections: [],
    total_detected_objects: 0,
    fresh_count: 0,
    defective_count: 0,
    per_vegetable_counts: {},
    visible_freshness_percentage: null,
    image: { width: 10, height: 10 },
    processing_time_ms: 1,
    warnings: [],
    automated_grade_authoritative: false,
    assessment_status: 'consistent_assessment',
    identity_outcome: 'matched',
    assessment_source: 'hybrid',
    declared_vegetable: 'Tomato',
    gemini_visual_identification: 'Tomato',
    gemini_vegetables: ['Tomato'],
    image_suitable: true,
    visible_damage: [],
    uncertainty_notes: [],
    validation_error: null,
    recommended_action: 'Review the raw detections and complete the usual manual checks.',
  }
  try {
    const proof = assessmentProof.createAssessmentProof('farmer-user', image, result)
    const verified = assessmentProof.verifyAssessmentProof(proof, 'farmer-user', image)
    assert.equal(verified.result.model_version, 'test-model')
    assert.throws(() => assessmentProof.verifyAssessmentProof(proof, 'another-user', image))
    assert.throws(() => assessmentProof.verifyAssessmentProof(proof, 'farmer-user', Uint8Array.from([4, 3, 2, 1])))
  } finally {
    if (previousToken === undefined) delete process.env.QUALITY_SERVICE_TOKEN
    else process.env.QUALITY_SERVICE_TOKEN = previousToken
  }
})

test('assessment proof separates farmer listing and admin review purposes', () => {
  const previousToken = process.env.QUALITY_SERVICE_TOKEN
  process.env.QUALITY_SERVICE_TOKEN = 'local-workflow-test-token-with-at-least-32-bytes'
  const image = Uint8Array.from([1, 2, 3, 4])
  const result = {
    model_version: 'test-model',
    detected_vegetables: ['Capsicum'],
    detections: [{
      class_id: 9,
      class_name: 'fresh_capsicum',
      vegetable: 'Capsicum',
      condition: 'fresh',
      confidence: 0.77,
      bounding_box: { x1: 0, y1: 0, x2: 2, y2: 2 },
    }],
    total_detected_objects: 1,
    fresh_count: 1,
    defective_count: 0,
    per_vegetable_counts: { Capsicum: { fresh: 1, defective: 0, total: 1 } },
    visible_freshness_percentage: 100,
    image: { width: 10, height: 10 },
    processing_time_ms: 1,
    warnings: [],
    automated_grade_authoritative: false,
    assessment_status: 'inconsistent_vegetable_identity',
    identity_outcome: 'mismatched',
    assessment_source: 'hybrid',
    declared_vegetable: 'Potato',
    gemini_visual_identification: 'Potato',
    gemini_vegetables: ['Potato'],
    image_suitable: true,
    visible_damage: [],
    uncertainty_notes: [],
    validation_error: null,
    recommended_action: 'The AI models disagree about the vegetable identity.',
  }
  try {
    assert.throws(() => assessmentProof.createAssessmentProof('farmer-user', image, result))
    const scope = {
      orderId: '00000000-0000-4000-8000-000000000001',
      orderItemId: '00000000-0000-4000-8000-000000000002',
    }
    const adminProof = assessmentProof.createAssessmentProof('admin-user', image, result, 'admin_verification', scope)
    assert.throws(() => assessmentProof.verifyAssessmentProof(adminProof, 'admin-user', image))
    assert.equal(
      assessmentProof.verifyAssessmentProof(adminProof, 'admin-user', image, 'admin_verification', 'Potatoes', scope).result.assessment_status,
      'inconsistent_vegetable_identity',
    )
    assert.throws(() =>
      assessmentProof.verifyAssessmentProof(adminProof, 'admin-user', image, 'admin_verification', 'Tomato', scope),
    )
    assert.throws(() =>
      assessmentProof.verifyAssessmentProof(adminProof, 'admin-user', image, 'admin_verification', 'Potatoes', {
        ...scope,
        orderItemId: '00000000-0000-4000-8000-000000000003',
      }),
    )
    assert.throws(() => assessmentProof.createAssessmentProof('admin-user', image, result, 'admin_verification'))
  } finally {
    if (previousToken === undefined) delete process.env.QUALITY_SERVICE_TOKEN
    else process.env.QUALITY_SERVICE_TOKEN = previousToken
  }
})

test('additive migration keeps assessment and storage access owner-scoped', () => {
  assert.match(qualityMigration, /CREATE TABLE public\.product_quality_assessments/i)
  assert.match(qualityMigration, /ALTER TABLE public\.product_quality_assessments ENABLE ROW LEVEL SECURITY/i)
  assert.match(qualityMigration, /farmer_id = public\.current_farmer_profile_id\(\)/i)
  assert.match(qualityMigration, /storage\.foldername\(name\)\)\[1\] = public\.current_verified_farmer_profile_id\(\)::TEXT/i)
  assert.match(qualityMigration, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE[\s\S]*FROM PUBLIC, anon, authenticated/i)
  assert.doesNotMatch(qualityMigration, /DISABLE ROW LEVEL SECURITY/i)
})
