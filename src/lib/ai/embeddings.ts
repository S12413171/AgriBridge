import 'server-only'
import { getGeminiConfiguration } from './configuration'
import { GeminiServiceError, withBoundedRetry } from './errors'
import { getGeminiClient } from './gemini-client'
import { isValidEmbeddingVector } from './knowledge-base'

const maxEmbeddingInputLength = 30000

async function embedText(text: string, taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY'): Promise<number[]> {
  const normalizedText = text.trim()
  if (!normalizedText || normalizedText.length > maxEmbeddingInputLength) {
    throw new GeminiServiceError('invalid_request', `Embedding input must contain 1 to ${maxEmbeddingInputLength} characters.`)
  }

  const { embeddingModel, embeddingDimensions } = getGeminiConfiguration()
  const response = await withBoundedRetry(() => getGeminiClient().models.embedContent({
    model: embeddingModel,
    contents: normalizedText,
    config: {
      taskType,
      outputDimensionality: embeddingDimensions,
    },
  }))
  const values = response.embeddings?.[0]?.values
  if (!values || !isValidEmbeddingVector(values, embeddingDimensions)) {
    throw new GeminiServiceError('upstream', 'Gemini returned an invalid embedding vector.')
  }
  return values
}

export function embedDocument(text: string): Promise<number[]> {
  return embedText(text, 'RETRIEVAL_DOCUMENT')
}

export function embedQuery(text: string): Promise<number[]> {
  return embedText(text, 'RETRIEVAL_QUERY')
}
