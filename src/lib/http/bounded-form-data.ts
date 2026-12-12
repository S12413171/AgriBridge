import { MULTIPART_OVERHEAD_BYTES } from './upload-limits'

export type BoundedFormDataResult =
  | { formData: FormData; status: null; error: null }
  | { formData: null; status: 400 | 413; error: string }

export async function readBoundedFormData(
  request: Request,
  maximumBytes: number,
  overheadBytes = MULTIPART_OVERHEAD_BYTES,
): Promise<BoundedFormDataResult> {
  const maximumRequestBytes = maximumBytes + overheadBytes
  const tooLargeMessage =
    `Multipart request exceeds ${maximumRequestBytes} bytes (payload limit ${maximumBytes} bytes, overhead allowance ${overheadBytes} bytes).`
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null) {
    const declaredLength = Number(contentLength)
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      return { formData: null, status: 400, error: 'Invalid request content length' }
    }
    if (declaredLength > maximumRequestBytes) {
      return { formData: null, status: 413, error: tooLargeMessage }
    }
  }

  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data;')) {
    return { formData: null, status: 400, error: 'A valid multipart image upload is required' }
  }

  const reader = request.body?.getReader()
  if (!reader) return { formData: null, status: 400, error: 'A valid multipart image upload is required' }
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maximumRequestBytes) {
        await reader.cancel()
        return { formData: null, status: 413, error: tooLargeMessage }
      }
      chunks.push(value)
    }
  } catch {
    return { formData: null, status: 400, error: 'A valid multipart image upload is required' }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    const headers = new Headers(request.headers)
    headers.delete('content-length')
    const boundedRequest = new Request(request.url, {
      method: 'POST',
      headers,
      body: bytes,
    })
    return { formData: await boundedRequest.formData(), status: null, error: null }
  } catch {
    return { formData: null, status: 400, error: 'Invalid product form data' }
  }
}
