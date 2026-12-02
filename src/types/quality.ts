import { z } from 'zod'

export const qualityAssessmentResultSchema = z.object({
  model_version: z.string(),
  detected_vegetables: z.array(z.string()),
  detections: z.array(z.object({
    class_id: z.number().int(),
    class_name: z.string(),
    vegetable: z.string(),
    condition: z.enum(['fresh', 'defective']),
    confidence: z.number().min(0).max(1),
    bounding_box: z.object({
      x1: z.number(),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
    }),
  })),
  total_detected_objects: z.number().int().nonnegative(),
  fresh_count: z.number().int().nonnegative(),
  defective_count: z.number().int().nonnegative(),
  per_vegetable_counts: z.record(z.string(), z.object({
    fresh: z.number().int().nonnegative(),
    defective: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })),
  visible_freshness_percentage: z.number().min(0).max(100).nullable(),
  image: z.object({ width: z.number().positive(), height: z.number().positive() }),
  processing_time_ms: z.number().nonnegative(),
  warnings: z.array(z.string()),
})

export type QualityAssessmentResult = z.infer<typeof qualityAssessmentResultSchema>
export const qualityAssessmentResponseSchema = qualityAssessmentResultSchema.extend({
  assessment_proof: z.string().min(1),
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

