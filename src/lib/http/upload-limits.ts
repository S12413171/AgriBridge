export const MAX_IMAGE_UPLOAD_BYTES = 4 * 1024 * 1024
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024
export const MAX_IMAGE_MULTIPART_REQUEST_BYTES =
  MAX_IMAGE_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES

export const IMAGE_UPLOAD_LIMIT_LABEL = '4 MiB (4,194,304 bytes)'
export const IMAGE_UPLOAD_TOO_LARGE_MESSAGE =
  `Image upload exceeds ${IMAGE_UPLOAD_LIMIT_LABEL}.`

export function isImageUploadTooLarge(size: number): boolean {
  return !Number.isSafeInteger(size) || size < 0 || size > MAX_IMAGE_UPLOAD_BYTES
}
