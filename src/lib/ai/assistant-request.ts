import { z } from 'zod'
import { readBoundedFormData } from '@/lib/http/bounded-form-data'
import { MULTIPART_OVERHEAD_BYTES } from '@/lib/http/upload-limits'
import { assistantPageIds, type AssistantLanguage } from './assistant-page-context'

export const maxAssistantBodyBytes = 12 * 1024
export const maxAssistantImageBytes = 5 * 1024 * 1024
export const maxAssistantMultipartOverheadBytes = MULTIPART_OVERHEAD_BYTES

const pageContextSchema = z.object({
  id: z.enum(assistantPageIds),
  route: z.string().min(1).max(64),
}).strict()

export const assistantRequestSchema = z.object({
  question: z.string().trim().min(1).max(1600),
  language: z.enum(['en', 'hi', 'mr']),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(900),
  }).strict()).max(6).optional().default([]),
  pageContext: pageContextSchema.optional(),
}).strict().superRefine((value, context) => {
  const historyCharacters = value.history.reduce((total, item) => total + item.content.length, 0)
  if (historyCharacters > 4500) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Conversation context is too long.',
    })
  }
})

export class AssistantBodyTooLargeError extends Error {}
export class AssistantMultipartError extends Error {}

const imageOnlyQuestion: Record<AssistantLanguage, string> = {
  en: 'Describe visible details in the uploaded image. State uncertainty clearly; do not make a formal assessment.',
  hi: 'अपलोड किए गए चित्र में दिखाई देने वाली जानकारी बताएँ। अनिश्चितता स्पष्ट करें; औपचारिक आकलन न करें।',
  mr: 'अपलोड केलेल्या प्रतिमेतील दिसणारे तपशील सांगा. अनिश्चितता स्पष्ट करा; औपचारिक मूल्यांकन करू नका.',
}

export async function readBoundedAssistantMultipart(
  request: Request,
): Promise<{ body: unknown; image: File }> {
  const bounded = await readBoundedFormData(
    request,
    maxAssistantImageBytes,
    maxAssistantMultipartOverheadBytes,
  )
  if (!bounded.formData) {
    if (bounded.status === 413) throw new AssistantBodyTooLargeError()
    throw new AssistantMultipartError()
  }

  const allowedFields = new Set(['question', 'language', 'history', 'pageContext', 'image'])
  let hasUnknownField = false
  const fieldCounts = new Map<string, number>()
  bounded.formData.forEach((_value, key) => {
    if (!allowedFields.has(key)) hasUnknownField = true
    fieldCounts.set(key, (fieldCounts.get(key) ?? 0) + 1)
  })
  if (hasUnknownField || [...fieldCounts.values()].some((count) => count > 1)) {
    throw new AssistantMultipartError()
  }

  const imageValues = bounded.formData.getAll('image')
  const image = imageValues.length === 1 ? imageValues[0] : null
  if (!(image instanceof File)) throw new AssistantMultipartError()
  if (image.size > maxAssistantImageBytes) throw new AssistantBodyTooLargeError()

  const language = bounded.formData.get('language')
  if (language !== 'en' && language !== 'hi' && language !== 'mr') throw new AssistantMultipartError()
  const questionValue = bounded.formData.get('question')
  if (questionValue !== null && typeof questionValue !== 'string') {
    throw new AssistantMultipartError()
  }
  const question = questionValue?.trim() || imageOnlyQuestion[language]

  const historyValue = bounded.formData.get('history')
  let history: unknown = []
  if (historyValue !== null) {
    if (typeof historyValue !== 'string') throw new AssistantMultipartError()
    try {
      history = JSON.parse(historyValue) as unknown
    } catch {
      throw new AssistantMultipartError()
    }
  }

  const pageContextValue = bounded.formData.get('pageContext')
  let pageContext: unknown
  if (pageContextValue !== null) {
    if (typeof pageContextValue !== 'string') throw new AssistantMultipartError()
    try {
      pageContext = JSON.parse(pageContextValue) as unknown
    } catch {
      throw new AssistantMultipartError()
    }
  }

  return {
    body: {
      question,
      language,
      history,
      ...(pageContext === undefined ? {} : { pageContext }),
    },
    image,
  }
}

export async function readBoundedAssistantJson(request: Request): Promise<unknown> {
  const contentLength = request.headers.get('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxAssistantBodyBytes) {
    throw new AssistantBodyTooLargeError()
  }
  if (!request.body) throw new SyntaxError('Request body is required.')

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxAssistantBodyBytes) {
      await reader.cancel()
      throw new AssistantBodyTooLargeError()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown
}
