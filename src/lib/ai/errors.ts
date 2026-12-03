export type GeminiErrorCategory =
  | 'invalid_credentials'
  | 'quota_exceeded'
  | 'model_unavailable'
  | 'invalid_request'
  | 'timeout'
  | 'connectivity'
  | 'upstream'

const safeMessages: Record<GeminiErrorCategory, string> = {
  invalid_credentials: 'Gemini credentials are invalid or lack permission.',
  quota_exceeded: 'Gemini quota is exhausted or rate limited.',
  model_unavailable: 'The configured Gemini model is unavailable for this API key.',
  invalid_request: 'Gemini rejected the request configuration.',
  timeout: 'The Gemini request timed out.',
  connectivity: 'Gemini could not be reached.',
  upstream: 'Gemini returned an upstream error.',
}

export class GeminiServiceError extends Error {
  constructor(
    readonly category: GeminiErrorCategory,
    message = safeMessages[category],
  ) {
    super(message)
    this.name = 'GeminiServiceError'
  }
}

export function getGeminiHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined

  const status = (error as { status?: unknown; code?: unknown }).status
    ?? (error as { code?: unknown }).code
  if (typeof status === 'number' && Number.isInteger(status)) return status
  if (typeof status === 'string' && /^\d{3}$/.test(status)) return Number(status)
  return undefined
}

export function toGeminiServiceError(error: unknown): GeminiServiceError {
  if (error instanceof GeminiServiceError) return error

  const status = getGeminiHttpStatus(error)
  if (status === 401 || status === 403) return new GeminiServiceError('invalid_credentials')
  if (status === 429) return new GeminiServiceError('quota_exceeded')
  if (status === 404) return new GeminiServiceError('model_unavailable')
  if (status === 408) return new GeminiServiceError('timeout')
  if (status !== undefined && status >= 400 && status < 500) {
    return new GeminiServiceError('invalid_request')
  }
  if (status !== undefined && status >= 500) return new GeminiServiceError('upstream')

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new GeminiServiceError('timeout')
  }
  if (error instanceof TypeError) return new GeminiServiceError('connectivity')
  return new GeminiServiceError('upstream')
}

export function isRetryableGeminiError(error: unknown): boolean {
  const status = getGeminiHttpStatus(error)
  if (status !== undefined) return [408, 500, 502, 503, 504].includes(status)
  return error instanceof TypeError
}

export async function withBoundedRetry<T>(
  operation: () => Promise<T>,
  options: { maxAttempts?: number; delayMs?: number } = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 2
  const delayMs = options.delayMs ?? 250
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 2) {
    throw new Error('maxAttempts must be one or two.')
  }
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 5000) {
    throw new Error('delayMs must be between zero and 5000.')
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (attempt === maxAttempts || !isRetryableGeminiError(error)) {
        throw toGeminiServiceError(error)
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  throw new GeminiServiceError('upstream')
}
