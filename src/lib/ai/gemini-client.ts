import 'server-only'
import { GoogleGenAI } from '@google/genai'
import { getGeminiConfiguration } from './configuration'
import { GeminiServiceError } from './errors'

let client: GoogleGenAI | undefined

export function getGeminiClient(): GoogleGenAI {
  if (client) return client

  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) {
    throw new GeminiServiceError('invalid_credentials', 'GEMINI_API_KEY is not configured on the server.')
  }

  const { requestTimeoutMs } = getGeminiConfiguration()
  client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: requestTimeoutMs,
      retryOptions: {
        attempts: 1,
      },
    },
  })
  return client
}
