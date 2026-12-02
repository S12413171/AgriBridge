import { NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { readBoundedFormData } from '@/lib/http/bounded-form-data'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 30_000

export class UploadBodyTooLargeError extends Error {}

export async function readBoundedMultipartFormData(request: Request): Promise<FormData> {
  const result = await readBoundedFormData(request, MAX_UPLOAD_BYTES)
  if (result.formData) return result.formData
  if (result.status === 413) throw new UploadBodyTooLargeError(result.error)
  throw new TypeError(result.error)
}

export async function requireVerifiedFarmer() {
  const { response } = await getVerifiedFarmerIdentity()
  return response
}

export async function getVerifiedFarmerIdentity() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) {
    return {
      identity: null,
      response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }),
    }
  }
  if (identity.role !== 'farmer' || !identity.isVerified) {
    return {
      identity: null,
      response: NextResponse.json({ error: 'Verified farmer access is required' }, { status: 403 }),
    }
  }
  return { identity, response: null }
}

export async function callQualityService(
  path: string,
  init?: RequestInit,
  transformSuccess?: (body: unknown) => unknown | Promise<unknown>,
) {
  const baseUrl = process.env.QUALITY_SERVICE_URL
  const token = process.env.QUALITY_SERVICE_TOKEN
  if (!baseUrl || !token || token.length < 32) {
    return NextResponse.json({ error: 'Quality assessment service is not configured' }, { status: 503 })
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        ...init?.headers,
        'X-Service-Token': token,
      },
      signal: controller.signal,
      cache: 'no-store',
    })
    if (response.ok) {
      const body: unknown = await response.json()
      return NextResponse.json(transformSuccess ? await transformSuccess(body) : body)
    }

    if ([400, 413, 415, 422].includes(response.status)) {
      const body: unknown = await response.json().catch(() => null)
      const detail =
        typeof body === 'object' && body !== null && 'detail' in body && typeof body.detail === 'string'
          ? body.detail
          : 'The image could not be assessed.'
      return NextResponse.json({ error: detail }, { status: response.status })
    }

    console.error('Quality inference service returned an unsuccessful response', {
      status: response.status,
    })
    return NextResponse.json(
      { error: 'Quality assessment is temporarily unavailable. Please try again.' },
      { status: response.status === 401 ? 503 : 502 }
    )
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'AbortError'
    console.error('Quality inference service request failed', {
      message: timedOut ? 'Request timed out' : error instanceof Error ? error.message : 'Unknown service error',
    })
    return NextResponse.json(
      { error: timedOut ? 'Quality assessment timed out. Please try again.' : 'Quality assessment service is unavailable.' },
      { status: timedOut ? 504 : 503 }
    )
  } finally {
    clearTimeout(timeout)
  }
}

export function isQualityUploadTooLarge(size: number) {
  return size > MAX_UPLOAD_BYTES
}

