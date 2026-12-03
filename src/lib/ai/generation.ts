import 'server-only'
import type { ContentListUnion, GenerateContentConfig } from '@google/genai'
import { getGeminiConfiguration } from './configuration'
import { GeminiServiceError, withBoundedRetry } from './errors'
import { getGeminiClient } from './gemini-client'
import type { ValidatedAssistantImage } from './assistant-image'

const maxPromptLength = 30000

export type TextGenerationOptions = Pick<
  GenerateContentConfig,
  'maxOutputTokens' | 'responseMimeType' | 'responseSchema' | 'systemInstruction'
>

function validateGenerationRequest(prompt: string, options: TextGenerationOptions): string {
  const normalizedPrompt = prompt.trim()
  if (!normalizedPrompt || normalizedPrompt.length > maxPromptLength) {
    throw new GeminiServiceError('invalid_request', `Prompt must contain 1 to ${maxPromptLength} characters.`)
  }
  const maxOutputTokens = options.maxOutputTokens ?? 1024
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 1024) {
    throw new GeminiServiceError('invalid_request', 'Output token limit must be from 64 through 1024.')
  }
  return normalizedPrompt
}

async function generateContent(
  contents: ContentListUnion,
  options: TextGenerationOptions,
): Promise<string> {
  const { generationModel } = getGeminiConfiguration()
  const response = await withBoundedRetry(() => getGeminiClient().models.generateContent({
    model: generationModel,
    contents,
    config: {
      maxOutputTokens: options.maxOutputTokens ?? 1024,
      ...(options.responseMimeType ? { responseMimeType: options.responseMimeType } : {}),
      ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
      ...(options.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
      temperature: 0.1,
    },
  }))
  const text = response.text?.trim()
  if (!text) throw new GeminiServiceError('upstream', 'Gemini returned no text content.')
  return text
}

export async function generateText(
  prompt: string,
  options: TextGenerationOptions = {},
): Promise<string> {
  const normalizedPrompt = validateGenerationRequest(prompt, options)
  return generateContent(normalizedPrompt, options)
}

export function buildGeminiImageContents(
  prompt: string,
  image: ValidatedAssistantImage,
): ContentListUnion {
  return [{
    role: 'user',
    parts: [
      { text: prompt },
      {
        inlineData: {
          mimeType: image.mimeType,
          data: Buffer.from(image.bytes).toString('base64'),
        },
      },
    ],
  }]
}

export async function generateTextWithImage(
  prompt: string,
  image: ValidatedAssistantImage,
  options: TextGenerationOptions = {},
): Promise<string> {
  const normalizedPrompt = validateGenerationRequest(prompt, options)
  return generateContent(buildGeminiImageContents(normalizedPrompt, image), options)
}
