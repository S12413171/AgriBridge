import { NextRequest, NextResponse } from 'next/server'
import { answerAssistantQuestion } from '@/lib/ai/assistant'
import { AssistantPlatformToolError } from '@/lib/ai/platform-tools'
import { GeminiServiceError } from '@/lib/ai/errors'
import {
  AssistantMultipartError,
  AssistantBodyTooLargeError,
  assistantRequestSchema,
  readBoundedAssistantJson,
  readBoundedAssistantMultipart,
} from '@/lib/ai/assistant-request'
import { validateAndNormalizeAssistantImage, AssistantImageValidationError } from '@/lib/ai/assistant-image'
import {
  consumeAssistantMultimodalRequest,
  consumeAssistantRequest,
} from '@/lib/ai/assistant-rate-limit'
import { getAssistantPageContext } from '@/lib/ai/assistant-page-context'
import type { ValidatedAssistantImage } from '@/lib/ai/assistant-image'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

export const runtime = 'nodejs'

function mapGeminiFailure(error: GeminiServiceError): { status: number; message: string; retryAfter?: string } {
  if (error.category === 'quota_exceeded') {
    return {
      status: 429,
      message: 'The assistant is temporarily rate limited. Please try again shortly.',
      retryAfter: '60',
    }
  }
  if (error.category === 'timeout') {
    return { status: 504, message: 'The assistant took too long to respond. Please retry.' }
  }
  return { status: 503, message: 'The assistant is temporarily unavailable.' }
}

export async function POST(request: NextRequest) {
  let identity
  try {
    identity = await getAuthenticatedIdentity()
  } catch (error) {
    console.error('Assistant identity verification failed:', {
      message: error instanceof Error ? error.message : 'Unexpected identity failure.',
    })
    return NextResponse.json({ error: 'Unable to verify your account right now.' }, { status: 503 })
  }
  if (!identity) {
    return NextResponse.json({ error: 'Sign in to use the AgriBridge assistant.' }, { status: 401 })
  }
  if (identity.role === 'admin') {
    const authorization = await getAdminFaceAuthorization()
    if (!authorization.identity) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
    identity = authorization.identity
  }

  const isMultipart = request.headers.get('content-type')
    ?.toLowerCase().startsWith('multipart/form-data;') ?? false
  let body: unknown
  let imageFile: File | undefined
  if (isMultipart) {
    const multimodalLimit = consumeAssistantMultimodalRequest(identity.userId)
    if (!multimodalLimit.allowed) {
      return NextResponse.json(
        { error: 'Image assistant request limit reached. Please try again shortly.' },
        { status: 429, headers: { 'Retry-After': String(multimodalLimit.retryAfterSeconds) } },
      )
    }
    try {
      const multipart = await readBoundedAssistantMultipart(request)
      body = multipart.body
      imageFile = multipart.image
    } catch (error) {
      if (error instanceof AssistantBodyTooLargeError) {
        return NextResponse.json({ error: 'Assistant image request exceeds the 5 MiB limit.' }, { status: 413 })
      }
      if (error instanceof AssistantMultipartError) {
        return NextResponse.json(
          { error: 'Attach one valid JPEG, PNG, or WebP image to a multipart assistant request.' },
          { status: 400 },
        )
      }
      console.error('Assistant image request body could not be read.')
      return NextResponse.json({ error: 'Unable to read the assistant image request.' }, { status: 400 })
    }
  } else {
    try {
      body = await readBoundedAssistantJson(request)
    } catch (error) {
      if (error instanceof AssistantBodyTooLargeError) {
        return NextResponse.json({ error: 'Assistant request is too large.' }, { status: 413 })
      }
      if (error instanceof SyntaxError) {
        return NextResponse.json({ error: 'A valid JSON assistant request is required.' }, { status: 400 })
      }
      console.error('Assistant request body could not be read.')
      return NextResponse.json({ error: 'Unable to read the assistant request.' }, { status: 400 })
    }
  }
  const parsed = assistantRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Assistant request is invalid.' },
      { status: 400 },
    )
  }

  const pageReference = parsed.data.pageContext
  const pageContext = pageReference
    ? getAssistantPageContext(pageReference, identity.role)
    : undefined
  if (pageReference && !pageContext) {
    return NextResponse.json(
      { error: 'This page context is not available for your account role.' },
      { status: 403 },
    )
  }

  const limit = consumeAssistantRequest(identity.userId)
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Assistant request limit reached. Please try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    )
  }

  let image: ValidatedAssistantImage | undefined
  if (imageFile) {
    try {
      image = await validateAndNormalizeAssistantImage(imageFile)
    } catch (error) {
      if (error instanceof AssistantImageValidationError) {
        return NextResponse.json(
          { error: error.reason === 'too_large'
            ? 'Assistant images must be 5 MiB or smaller.'
            : error.message },
          { status: error.reason === 'too_large' ? 413 : 400 },
        )
      }
      console.error('Assistant image validation failed.')
      return NextResponse.json({ error: 'The selected image could not be validated.' }, { status: 400 })
    }
  }

  try {
    const supabase = await createClient()
    const result = await answerAssistantQuestion({
      question: parsed.data.question,
      language: parsed.data.language,
      history: parsed.data.history,
      role: identity.role,
      supabase,
      ...(pageReference ? { pageContext: pageReference } : {}),
      ...(image ? { image } : {}),
    })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof AssistantPlatformToolError) {
      const status = error.category === 'authorization' ? 403
        : error.category === 'migration' ? 503
          : error.category === 'profile' ? 403 : 503
      return NextResponse.json({ error: error.message }, { status })
    }
    if (error instanceof GeminiServiceError) {
      const failure = mapGeminiFailure(error)
      return NextResponse.json(
        { error: failure.message },
        {
          status: failure.status,
          headers: failure.retryAfter ? { 'Retry-After': failure.retryAfter } : undefined,
        },
      )
    }
    console.error('Assistant request failed:', {
      message: error instanceof Error ? error.message : 'Unexpected assistant failure.',
    })
    return NextResponse.json({ error: 'The assistant is temporarily unavailable.' }, { status: 503 })
  }
}
