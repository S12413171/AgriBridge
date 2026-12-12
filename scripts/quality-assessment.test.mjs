import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  combineQualityAssessment,
  inspectQualityImageWithGemini,
  isFarmerListingAssessmentEligible,
} from '../src/lib/quality/hybrid-assessment.ts'
import {
  canonicalSupportedVegetableKey,
  getDetectedCropForConfirmation,
  supportedVegetableLabels,
} from '../src/lib/quality/identity.ts'
import { GeminiServiceError } from '../src/lib/ai/errors.ts'

const qualityServer = await readFile(new URL('../src/lib/quality/server.ts', import.meta.url), 'utf8')
const qualityPredictRoute = await readFile(
  new URL('../src/app/api/quality/predict/route.ts', import.meta.url),
  'utf8',
)
const qualityClassesRoute = await readFile(
  new URL('../src/app/api/quality/classes/route.ts', import.meta.url),
  'utf8',
)

const image = {
  bytes: Uint8Array.from([1, 2, 3]),
  mimeType: 'image/jpeg',
  width: 10,
  height: 10,
  sourceFormat: 'jpeg',
}

function detection(classId, confidence = 0.9, box = [1, 1, 8, 8]) {
  const classes = [
    ['defected_Potato', 'Potato', 'defective'],
    ['defected_bitter_gourd', 'Bitter Gourd', 'defective'],
    ['defected_brinjal', 'Brinjal', 'defective'],
    ['defected_capsicum', 'Capsicum', 'defective'],
    ['defected_onion', 'Onion', 'defective'],
    ['defected_pointed_gourd', 'Pointed Gourd', 'defective'],
    ['defected_tomato', 'Tomato', 'defective'],
    ['fresh_bitter_gourd', 'Bitter Gourd', 'fresh'],
    ['fresh_brinjal', 'Brinjal', 'fresh'],
    ['fresh_capsicum', 'Capsicum', 'fresh'],
    ['fresh_onion', 'Onion', 'fresh'],
    ['fresh_pointed_gourd', 'Pointed Gourd', 'fresh'],
    ['fresh_potato', 'Potato', 'fresh'],
    ['fresh_tomato', 'Tomato', 'fresh'],
  ]
  const [class_name, vegetable, condition] = classes[classId]
  return {
    class_id: classId,
    class_name,
    vegetable,
    condition,
    confidence,
    bounding_box: { x1: box[0], y1: box[1], x2: box[2], y2: box[3] },
  }
}

function modelResult(detections) {
  const counts = {}
  for (const item of detections) {
    counts[item.vegetable] ??= { fresh: 0, defective: 0, total: 0 }
    counts[item.vegetable][item.condition] += 1
    counts[item.vegetable].total += 1
  }
  const fresh = detections.filter((item) => item.condition === 'fresh').length
  return {
    model_version: 'test-yolo',
    detected_vegetables: Object.keys(counts),
    detections,
    total_detected_objects: detections.length,
    fresh_count: fresh,
    defective_count: detections.length - fresh,
    per_vegetable_counts: counts,
    visible_freshness_percentage: detections.length ? Math.round((fresh / detections.length) * 10000) / 100 : null,
    image: { width: 10, height: 10 },
    processing_time_ms: 1,
    warnings: [],
  }
}

function visual(identityStatus, vegetables, overrides = {}) {
  return {
    available: true,
    assessment: {
      identityStatus,
      vegetables,
      imageSuitable: true,
      visibleDamage: [],
      uncertaintyNotes: [],
      ...overrides,
    },
  }
}

test('shared vegetable identity normalization maps supported aliases to canonical keys', () => {
  assert.deepEqual(Object.keys(supportedVegetableLabels), [
    'potato',
    'bitter_gourd',
    'brinjal',
    'capsicum',
    'onion',
    'pointed_gourd',
    'tomato',
  ])
  for (const [alias, key] of [
    ['Potatoes', 'potato'],
    ['Bitter Gourd', 'bitter_gourd'],
    ['Karela', 'bitter_gourd'],
    ['Eggplant', 'brinjal'],
    ['Aubergine', 'brinjal'],
    ['Bell pepper', 'capsicum'],
    ['Sweet pepper', 'capsicum'],
    ['Onions', 'onion'],
    ['Pointed Gourd', 'pointed_gourd'],
    ['Parwal', 'pointed_gourd'],
    ['Tomatoes', 'tomato'],
  ]) {
    assert.equal(canonicalSupportedVegetableKey(alias), key, alias)
  }
  assert.equal(canonicalSupportedVegetableKey('Radish'), null)
})

test('the trained potato class stays potato when YOLO and Gemini agree', () => {
  const result = combineQualityAssessment(modelResult([detection(12)]), 'Potatoes', visual('supported', ['potato']))
  assert.equal(result.detections[0].class_name, 'fresh_potato')
  assert.equal(result.detections[0].vegetable, 'Potato')
  assert.equal(result.assessment_status, 'consistent_assessment')
  assert.equal(result.identity_outcome, 'matched')
  assert.equal(result.assessment_source, 'hybrid')
  assert.equal(result.automated_grade_authoritative, false)
  assert.equal(isFarmerListingAssessmentEligible(result), true)
})

test('potato declared and seen by Gemini is rejected when YOLO says capsicum', () => {
  const result = combineQualityAssessment(modelResult([detection(9, 0.77)]), 'Potato', visual('supported', ['potato']))
  assert.equal(result.detections[0].vegetable, 'Capsicum')
  assert.equal(result.assessment_status, 'inconsistent_vegetable_identity')
  assert.equal(result.identity_outcome, 'models_disagree')
  assert.match(result.recommended_action, /Review the identity assessment/)
  assert.equal(isFarmerListingAssessmentEligible(result), false)
})

test('both models agree on potato when tomatoes are declared', () => {
  const result = combineQualityAssessment(modelResult([detection(12, 0.781)]), 'Tomatoes', visual('supported', ['potato']))
  assert.equal(result.identity_outcome, 'models_agree_different_crop')
  assert.equal(result.assessment_status, 'inconsistent_vegetable_identity')
  assert.equal(getDetectedCropForConfirmation(result.identity_outcome, result.gemini_vegetables), 'Potatoes')
  assert.equal(isFarmerListingAssessmentEligible(result), false)
})

test('genuine model disagreement is distinct from a shared different crop', () => {
  const result = combineQualityAssessment(modelResult([detection(12)]), 'Tomatoes', visual('supported', ['tomato']))
  assert.equal(result.identity_outcome, 'models_disagree')
  assert.equal(getDetectedCropForConfirmation(result.identity_outcome, result.gemini_vegetables), null)
})

test('declared unsupported produce is never accepted as a trained class', () => {
  const result = combineQualityAssessment(modelResult([]), 'Cabbage', visual('unsupported', []))
  assert.equal(result.assessment_status, 'unsupported_vegetable')
  assert.equal(result.identity_outcome, 'unsupported_commodity')
})

test('zero detections and low detector scores require review', () => {
  const noDetections = combineQualityAssessment(modelResult([]), 'Potato', visual('supported', ['potato']))
  const lowScore = combineQualityAssessment(modelResult([detection(12, 0.43)]), 'Potato', visual('supported', ['potato']))
  assert.equal(noDetections.assessment_status, 'insufficient_detections')
  assert.equal(noDetections.identity_outcome, 'no_detection')
  assert.equal(lowScore.assessment_status, 'low_confidence_assessment')
  assert.equal(lowScore.identity_outcome, 'uncertain')
})

test('mixed produce detections are retained and require manual review', () => {
  const detections = [
    detection(12, 0.9, [0, 0, 4, 4]),
    detection(9, 0.88, [5, 5, 9, 9]),
  ]
  const result = combineQualityAssessment(modelResult(detections), null, visual('mixed', ['potato', 'capsicum']))
  assert.deepEqual(result.detections.map((item) => item.vegetable), ['Potato', 'Capsicum'])
  assert.equal(result.assessment_status, 'manual_review_required')
})

test('conflicting YOLO classes cannot produce a matched commodity outcome', () => {
  const result = combineQualityAssessment(
    modelResult([detection(12, 0.9), detection(9, 0.88, [5, 5, 9, 9])]),
    'Potato',
    visual('supported', ['potato']),
  )
  assert.equal(result.identity_outcome, 'conflicting_detections')
  assert.equal(result.assessment_status, 'manual_review_required')
  assert.equal(result.detections.length, 2)
})

test('Gemini cannot override a reliable YOLO mismatch with the expected commodity', () => {
  const result = combineQualityAssessment(
    modelResult([detection(9, 0.91)]),
    'Potato',
    visual('supported', ['potato']),
  )
  assert.equal(result.identity_outcome, 'models_disagree')
  assert.equal(result.detections[0].vegetable, 'Capsicum')
})

test('one reliable mismatching class remains blocked despite a low-confidence expected-class detection', () => {
  const result = combineQualityAssessment(
    modelResult([detection(9, 0.88), detection(12, 0.31, [5, 5, 9, 9])]),
    'Potato',
    visual('supported', ['potato']),
  )
  assert.equal(result.identity_outcome, 'models_disagree')
  assert.equal(result.assessment_status, 'inconsistent_vegetable_identity')
})

test('Gemini image unsuitability and identity disagreement are explicit', () => {
  const unsuitable = combineQualityAssessment(
    modelResult([detection(12)]),
    'Potato',
    visual('supported', ['potato'], { imageSuitable: false }),
  )
  const disagree = combineQualityAssessment(modelResult([detection(9)]), null, visual('supported', ['potato']))
  assert.equal(unsuitable.assessment_status, 'image_unsuitable')
  assert.equal(disagree.assessment_status, 'inconsistent_vegetable_identity')
})

test('Gemini timeout and quota failures remain visibly unvalidated', async () => {
  for (const category of ['timeout', 'quota_exceeded']) {
    const validation = await inspectQualityImageWithGemini(image, 'Potato', async () => {
      throw new GeminiServiceError(category)
    })
    const result = combineQualityAssessment(modelResult([detection(12)]), 'Potato', validation)
    assert.deepEqual(validation, { available: false, error: category })
    assert.equal(result.assessment_status, 'independent_validation_unavailable')
    assert.equal(result.gemini_visual_identification, null)
    assert.equal(isFarmerListingAssessmentEligible(result), false)
  }
})

test('prediction and classes routes select independent upstream timeouts and execution budgets', () => {
  assert.match(qualityServer, /QUALITY_PREDICTION_TIMEOUT_MS = 120_000/)
  assert.match(qualityServer, /QUALITY_CLASSES_TIMEOUT_MS = 30_000/)
  assert.match(qualityServer, /timeoutMs = QUALITY_PREDICTION_TIMEOUT_MS/)
  assert.match(qualityPredictRoute, /callQualityService\(\s*'\/api\/quality\/predict'/)
  assert.match(qualityPredictRoute, /export const maxDuration = 180/)
  assert.match(qualityClassesRoute, /QUALITY_CLASSES_TIMEOUT_MS/)
  assert.match(qualityClassesRoute, /export const maxDuration = 60/)
})

test('upstream timeout includes response parsing but is cleared before Gemini transformation', () => {
  const successBranchStart = qualityServer.indexOf('if (response.ok) {')
  const badRequestBranchStart = qualityServer.indexOf('if ([400, 413, 415, 422].includes(response.status))')
  const successBranch = qualityServer.slice(successBranchStart, badRequestBranchStart)
  assert.ok(successBranchStart >= 0)
  assert.ok(successBranch.indexOf('await response.json()') >= 0)
  assert.ok(successBranch.indexOf('clearTimeout(timeout)') < successBranch.indexOf('await transformSuccess(body)'))
  assert.match(qualityServer, /if \(controller\.signal\.aborted\) throw error/)
})

test('malformed YOLO class mappings are rejected before being shown or signed', () => {
  const invalid = modelResult([detection(12)])
  invalid.detections[0].vegetable = 'Capsicum'
  assert.throws(
    () => combineQualityAssessment(invalid, 'Potato', visual('supported', ['potato'])),
    /invalid YOLO assessment/,
  )
})

test('inconsistent YOLO count summaries are rejected', () => {
  const invalid = modelResult([detection(12)])
  invalid.detected_vegetables = ['Capsicum']
  assert.throws(
    () => combineQualityAssessment(invalid, 'Potato', visual('supported', ['potato'])),
    /inconsistent detection summaries/,
  )
})

