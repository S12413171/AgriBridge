import { z } from 'zod'
import { supportedVegetableLabels } from '../lib/quality/identity'

export {
  canonicalSupportedVegetableKey,
  supportedVegetableLabels,
} from '../lib/quality/identity'
export type {
  SupportedVegetable,
  SupportedVegetableKey,
} from '../lib/quality/identity'

export const supportedQualityVegetables = Object.values(supportedVegetableLabels)

export const qualityAssessmentStatusSchema = z.enum([
  'consistent_assessment',
  'inconsistent_vegetable_identity',
  'low_confidence_assessment',
  'unsupported_vegetable',
  'insufficient_detections',
  'image_unsuitable',
  'independent_validation_unavailable',
  'manual_review_required',
])

export const productIdentityOutcomeSchema = z.enum([
  'matched',
  'mismatched',
  'models_agree_different_crop',
  'models_disagree',
  'uncertain',
  'no_detection',
  'unsupported_commodity',
  'conflicting_detections',
])
export type ProductIdentityOutcome = z.infer<typeof productIdentityOutcomeSchema>

export const qualityAssessmentSourceSchema = z.enum([
  'hybrid',
  'yolo_only',
  'manual_review',
])

const expectedClasses = [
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
] as const

const qualityDetectionSchema = z.object({
  class_id: z.number().int().min(0).max(expectedClasses.length - 1),
  class_name: z.string(),
  vegetable: z.string(),
  condition: z.enum(['fresh', 'defective']),
  confidence: z.number().finite().min(0).max(1),
  bounding_box: z.object({
    x1: z.number().finite().nonnegative(),
    y1: z.number().finite().nonnegative(),
    x2: z.number().finite().nonnegative(),
    y2: z.number().finite().nonnegative(),
  }),
}).superRefine((detection, context) => {
  const expected = expectedClasses[detection.class_id]
  if (!expected || detection.class_name !== expected[0]
    || detection.vegetable !== expected[1] || detection.condition !== expected[2]) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Detection class ID, label, vegetable, and condition must match the trained model mapping.',
    })
  }
  if (detection.bounding_box.x2 <= detection.bounding_box.x1
    || detection.bounding_box.y2 <= detection.bounding_box.y1) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Detection bounding-box coordinates must have positive area.' })
  }
})

const qualityDetectionsSchema = z.array(qualityDetectionSchema).max(500).superRefine((detections, context) => {
  const detectedVegetables = [...new Set(detections.map((detection) => detection.vegetable))]
  if (detectedVegetables.length > supportedQualityVegetables.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Detection list contains unsupported vegetables.' })
  }
})

export const yoloQualityAssessmentSchema = z.object({
  model_version: z.string(),
  detected_vegetables: z.array(z.string()),
  detections: qualityDetectionsSchema,
  total_detected_objects: z.number().int().nonnegative(),
  fresh_count: z.number().int().nonnegative(),
  defective_count: z.number().int().nonnegative(),
  per_vegetable_counts: z.record(z.string(), z.object({
    fresh: z.number().int().nonnegative(),
    defective: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })),
  visible_freshness_percentage: z.number().finite().min(0).max(100).nullable(),
  image: z.object({ width: z.number().finite().positive(), height: z.number().finite().positive() }),
  processing_time_ms: z.number().finite().nonnegative(),
  warnings: z.array(z.string()),
})

export const qualityAssessmentResultSchema = yoloQualityAssessmentSchema.extend({
  automated_grade_authoritative: z.literal(false),
  assessment_status: qualityAssessmentStatusSchema,
  identity_outcome: productIdentityOutcomeSchema.default('uncertain'),
  assessment_source: qualityAssessmentSourceSchema.default('hybrid'),
  declared_vegetable: z.string().nullable(),
  gemini_visual_identification: z.string().nullable(),
  gemini_vegetables: z.array(z.string()).max(supportedQualityVegetables.length),
  image_suitable: z.boolean().nullable(),
  visible_damage: z.array(z.string().max(240)).max(8),
  uncertainty_notes: z.array(z.string().max(240)).max(8),
  validation_error: z.enum([
    'quota_exceeded',
    'timeout',
    'invalid_credentials',
    'model_unavailable',
    'invalid_request',
    'connectivity',
    'upstream',
    'invalid_response',
  ]).nullable(),
  recommended_action: z.string().min(1).max(400),
})

export type QualityAssessmentResult = z.infer<typeof qualityAssessmentResultSchema>
export const qualityAssessmentResponseSchema = qualityAssessmentResultSchema.extend({
  assessment_proof: z.string().min(1).nullable(),
  assessment_expires_at: z.string().datetime().nullable().optional(),
})
export type QualityAssessmentResponse = z.infer<typeof qualityAssessmentResponseSchema>

export interface QualityDetection {
  class_id: number
  class_name: string
  vegetable: string
  condition: 'fresh' | 'defective'
  confidence: number
  bounding_box: {
    x1: number
    y1: number
    x2: number
    y2: number
  }
}

export interface ProductQualityAssessment {
  detected_count: number
  fresh_count: number
  defective_count: number
  visible_freshness_percentage: number | null
  detections: QualityDetection[]
  model_version: string
  assessed_at: string
}

export const productQualityAssessmentSchema = z.object({
  detected_count: z.number().int().nonnegative(),
  fresh_count: z.number().int().nonnegative(),
  defective_count: z.number().int().nonnegative(),
  visible_freshness_percentage: z.number().min(0).max(100).nullable(),
  detections: qualityAssessmentResultSchema.shape.detections,
  model_version: z.string(),
  assessed_at: z.string(),
})

