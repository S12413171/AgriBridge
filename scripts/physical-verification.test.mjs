import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createManualReviewAssessment } from '../src/lib/quality/hybrid-assessment.ts'
import { createAssessmentProof, verifyAssessmentProof } from '../src/lib/quality/proof.ts'
import { evaluateApprovedProductIdentity } from '../src/lib/logistics/verification-identity.ts'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = (path) => readFileSync(resolve(root, path), 'utf8')
const verificationApi = read('src/app/api/logistics/verifications/route.ts')
const assessmentApi = read('src/app/api/logistics/verification-assessment/route.ts')
const farmerQualityApi = read('src/app/api/quality/predict/route.ts')
const verificationUi = read('src/components/logistics/consignment-verification.tsx')
const migration = read('supabase/migrations/022_physical_verification_product_identity.sql')

const scope = {
  orderId: '00000000-0000-4000-8000-000000000001',
  orderItemId: '00000000-0000-4000-8000-000000000002',
}

test('approval policy requires a verified assessment and blocks reliable mismatches', () => {
  const common = {
    expectedCommodity: 'Potatoes',
    observedCommodity: 'Potato',
    assessmentVerified: true,
    manualConfirmation: true,
    requiresManualReview: false,
  }
  assert.deepEqual(evaluateApprovedProductIdentity({ ...common, outcome: 'matched' }), {
    allowed: true,
    identityMatches: true,
  })
  assert.equal(evaluateApprovedProductIdentity({ ...common, outcome: 'mismatched' }).allowed, false)
  assert.equal(evaluateApprovedProductIdentity({ ...common, outcome: 'mismatched' }).identityMatches, false)
  assert.equal(evaluateApprovedProductIdentity({
    ...common,
    outcome: 'uncertain',
    manualConfirmation: false,
  }).allowed, false)
  assert.equal(evaluateApprovedProductIdentity({
    ...common,
    outcome: 'uncertain',
    manualConfirmation: true,
  }).allowed, true)
  assert.equal(evaluateApprovedProductIdentity({
    ...common,
    outcome: 'matched',
    assessmentVerified: false,
  }).allowed, false)
})

test('legacy catalog snapshots require explicit administrator confirmation', () => {
  const result = evaluateApprovedProductIdentity({
    expectedCommodity: 'Cabbage',
    observedCommodity: 'Cabbage',
    outcome: 'matched',
    assessmentVerified: true,
    manualConfirmation: false,
    requiresManualReview: true,
  })
  assert.equal(result.allowed, false)
  assert.equal(evaluateApprovedProductIdentity({
    expectedCommodity: 'Cabbage',
    observedCommodity: 'Cabbage',
    outcome: 'matched',
    assessmentVerified: true,
    manualConfirmation: true,
    requiresManualReview: true,
  }).allowed, true)
})

test('manual assessment explicitly reports unsupported commodity without inventing detections', () => {
  const result = createManualReviewAssessment('Cabbage', { width: 20, height: 10 })
  assert.equal(result.identity_outcome, 'unsupported_commodity')
  assert.equal(result.assessment_source, 'manual_review')
  assert.deepEqual(result.detections, [])
  assert.equal(result.automated_grade_authoritative, false)
})

test('admin assessment proof is bound to the exact image, order allocation, and short freshness window', () => {
  const previousToken = process.env.QUALITY_SERVICE_TOKEN
  const originalNow = Date.now
  process.env.QUALITY_SERVICE_TOKEN = 'local-physical-verification-test-token-32-bytes'
  Date.now = () => 1_800_000_000_000
  const image = Uint8Array.from([1, 2, 3, 4])
  const result = createManualReviewAssessment('Cabbage', { width: 20, height: 10 })
  try {
    const proof = createAssessmentProof('admin-user', image, result, 'admin_verification', scope)
    assert.equal(
      verifyAssessmentProof(proof, 'admin-user', image, 'admin_verification', 'Cabbage', scope).result.identity_outcome,
      'unsupported_commodity',
    )
    assert.throws(() => verifyAssessmentProof(
      proof,
      'admin-user',
      Uint8Array.from([4, 3, 2, 1]),
      'admin_verification',
      'Cabbage',
      scope,
    ), /uploaded image/)
    assert.throws(() => verifyAssessmentProof(
      proof,
      'admin-user',
      image,
      'admin_verification',
      'Cabbage',
      { ...scope, orderItemId: '00000000-0000-4000-8000-000000000003' },
    ), /different order allocation/)
    assert.throws(() => verifyAssessmentProof(
      proof,
      'another-admin',
      image,
      'admin_verification',
      'Cabbage',
      scope,
    ), /different user/)
    Date.now = () => 1_800_000_301_000
    assert.throws(() => verifyAssessmentProof(
      proof,
      'admin-user',
      image,
      'admin_verification',
      'Cabbage',
      scope,
    ), /expired/)
  } finally {
    Date.now = originalNow
    if (previousToken === undefined) delete process.env.QUALITY_SERVICE_TOKEN
    else process.env.QUALITY_SERVICE_TOKEN = previousToken
  }
})

test('assessment proofs and verification submissions use the original unmodified image bytes', () => {
  assert.match(farmerQualityApi, /const imageBytes = new Uint8Array\(await image\.arrayBuffer\(\)\)/)
  assert.match(farmerQualityApi, /createAssessmentProof\(identity\.userId,\s*imageBytes,/)
  assert.match(assessmentApi, /const bytes = new Uint8Array\(await image\.arrayBuffer\(\)\)/)
  assert.match(assessmentApi, /createAssessmentProof\(identity\.userId,\s*bytes,/)
  assert.match(verificationApi, /const imageBytes = new Uint8Array\(await file\.arrayBuffer\(\)\)/)
  assert.match(verificationApi, /verifyAssessmentProof\([\s\S]*?imageBytes/)
  assert.match(verificationApi, /createHash\('sha256'\)\.update\(imageBytes\)/)
  assert.match(verificationUi, /formData\.append\('file', file\)/)
})

test('API ignores client AI identity claims and validates server-signed allocation proof', () => {
  assert.match(verificationApi, /identity\.role !== 'admin'/)
  assert.doesNotMatch(verificationApi, /formData\.get\('identity_matches'\)/)
  assert.match(verificationApi, /verifyAssessmentProof\([\s\S]*'admin_verification'[\s\S]*\{ orderId, orderItemId \}/)
  assert.match(verificationApi, /evaluateApprovedProductIdentity/)
  assert.match(verificationApi, /if \(decision === 'approved'\)/)
  assert.match(assessmentApi, /get_marketplace_consignment_verification_context/)
  assert.match(assessmentApi, /const declaredVegetable = allocation\.product_name/)
  assert.doesNotMatch(assessmentApi, /formData\.get\('declared_vegetable'\)/)
})

test('additive database migration keeps snapshots, authorization, GPS, resolution, and identity gates', () => {
  assert.match(migration, /product_name_snapshot TEXT/)
  assert.match(migration, /original_image_url, original_image_sha256/)
  assert.match(migration, /COALESCE\(v_image_sha256, v_assessment->>'image_sha256'\)/)
  assert.match(migration, /v_product_name, 'order_time'/)
  assert.match(migration, /legacy_catalog_backfill/)
  assert.match(migration, /VERIFICATION_ORDERED_PRODUCT_SNAPSHOT_REQUIRED/)
  assert.match(migration, /assessment_proof_verified/)
  assert.match(migration, /VERIFICATION_PRODUCT_IDENTITY_MISMATCH/)
  assert.match(migration, /authorized_verifier_id = v_user_id/)
  assert.match(migration, /v_device_distance_km > v_max_device_distance_km/)
  assert.match(migration, /'resolved'/)
  assert.match(verificationUi, /Approval blocked until these checks pass/)
  assert.match(verificationUi, /Record a resolution before re-verifying/)
})
