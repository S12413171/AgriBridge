import { getGeminiConfiguration } from './configuration'

export const ragEmbeddingDimensions = 768
export const ragMinimumSimilarityDefault = 0.3

export function getRagConfiguration(env: Record<string, string | undefined> = process.env) {
  const gemini = getGeminiConfiguration(env)
  const rawThreshold = env.RAG_MIN_SIMILARITY?.trim() || String(ragMinimumSimilarityDefault)
  const minimumSimilarity = Number(rawThreshold)
  if (!Number.isFinite(minimumSimilarity) || minimumSimilarity < -1 || minimumSimilarity > 1) {
    throw new Error('RAG_MIN_SIMILARITY must be a finite number from -1 through 1.')
  }
  if (gemini.embeddingModel !== 'gemini-embedding-001' || gemini.embeddingDimensions !== ragEmbeddingDimensions) {
    throw new Error('RAG requires gemini-embedding-001 with exactly 768 dimensions.')
  }
  return {
    embeddingModel: gemini.embeddingModel,
    embeddingDimensions: ragEmbeddingDimensions,
    minimumSimilarity,
  }
}
