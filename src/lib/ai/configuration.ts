export interface GeminiConfiguration {
  generationModel: string
  embeddingModel: string
  embeddingDimensions: number
  requestTimeoutMs: number
}

const modelIdentifierPattern = /^[A-Za-z0-9._-]+$/

export function getGeminiConfiguration(
  env: Record<string, string | undefined> = process.env,
): GeminiConfiguration {
  const generationModel = env.GEMINI_GENERATION_MODEL?.trim() || 'gemini-3.5-flash-lite'
  const embeddingModel = env.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001'
  const rawDimensions = env.GEMINI_EMBEDDING_DIMENSIONS?.trim() || '768'
  const rawTimeout = env.GEMINI_REQUEST_TIMEOUT_MS?.trim() || '20000'
  const embeddingDimensions = Number(rawDimensions)
  const requestTimeoutMs = Number(rawTimeout)

  if (!modelIdentifierPattern.test(generationModel) || !modelIdentifierPattern.test(embeddingModel)) {
    throw new Error('Gemini model identifiers must contain only letters, numbers, dots, underscores, or hyphens.')
  }
  if (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 128 || embeddingDimensions > 3072) {
    throw new Error('GEMINI_EMBEDDING_DIMENSIONS must be an integer from 128 through 3072.')
  }
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1000 || requestTimeoutMs > 120000) {
    throw new Error('GEMINI_REQUEST_TIMEOUT_MS must be an integer from 1000 through 120000.')
  }

  return { generationModel, embeddingModel, embeddingDimensions, requestTimeoutMs }
}
