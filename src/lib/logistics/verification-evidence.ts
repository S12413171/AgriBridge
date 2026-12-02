export interface HistoricalQualityAssessment {
  state: 'complete' | 'partial' | 'unavailable' | 'none'
  modelVersion?: string
  freshnessPercentage?: number
  imageSha256?: string
  freshCount?: number
  defectiveCount?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

export function parseHistoricalQualityAssessment(value: unknown): HistoricalQualityAssessment {
  if (value === null || value === undefined) return { state: 'none' }
  if (!isRecord(value)) return { state: 'partial' }
  if (value.status === 'unavailable' || value.snapshot_source === 'legacy_migration') {
    return { state: 'unavailable' }
  }

  const modelVersion = nonEmptyString(value.model_version)
  const freshCount = nonNegativeInteger(value.fresh_count)
  const defectiveCount = nonNegativeInteger(value.defective_count)
  const freshnessPercentage = typeof value.visible_freshness_percentage === 'number'
    && Number.isFinite(value.visible_freshness_percentage)
    && value.visible_freshness_percentage >= 0
    && value.visible_freshness_percentage <= 100
    ? value.visible_freshness_percentage
    : undefined
  const imageSha256 = typeof value.image_sha256 === 'string'
    && /^[a-f0-9]{64}$/i.test(value.image_sha256)
    ? value.image_sha256
    : undefined

  const complete = Boolean(
    modelVersion
    && freshCount !== undefined
    && defectiveCount !== undefined
    && imageSha256,
  )

  return {
    state: complete ? 'complete' : 'partial',
    ...(modelVersion ? { modelVersion } : {}),
    ...(freshCount !== undefined ? { freshCount } : {}),
    ...(defectiveCount !== undefined ? { defectiveCount } : {}),
    ...(freshnessPercentage !== undefined ? { freshnessPercentage } : {}),
    ...(imageSha256 ? { imageSha256 } : {}),
  }
}
