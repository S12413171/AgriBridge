import 'server-only'
import sharp from 'sharp'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import { maxAssistantImageBytes } from './assistant-request'

const maximumImagePixels = 25_000_000
const maximumImageSide = 8_192
const maximumOutputSide = 2_048
const maximumAcceptedInputBytes = 10 * 1024 * 1024

export class AssistantImageValidationError extends Error {
  constructor(
    readonly reason: 'too_large' | 'invalid',
    message: string,
  ) {
    super(message)
    this.name = 'AssistantImageValidationError'
  }
}

export interface ValidatedAssistantImage {
  bytes: Uint8Array
  mimeType: 'image/jpeg'
  width: number
  height: number
  sourceFormat: 'jpeg' | 'png' | 'webp'
}

const supportedFormats = {
  jpg: { format: 'jpeg', mimeType: 'image/jpeg' },
  png: { format: 'png', mimeType: 'image/png' },
  webp: { format: 'webp', mimeType: 'image/webp' },
} as const

export async function validateAndNormalizeAssistantImage(
  file: File,
  maximumBytes = maxAssistantImageBytes,
): Promise<ValidatedAssistantImage> {
  if (!Number.isInteger(maximumBytes) || maximumBytes <= 0 || maximumBytes > maximumAcceptedInputBytes) {
    throw new RangeError(`maximumBytes must be from 1 through ${maximumAcceptedInputBytes}.`)
  }
  if (file.size === 0) {
    throw new AssistantImageValidationError('invalid', 'The selected image is empty.')
  }
  if (file.size > maximumBytes) {
    throw new AssistantImageValidationError('too_large', `Images must be ${Math.floor(maximumBytes / 1024 / 1024)} MiB or smaller.`)
  }

  let input: Buffer
  try {
    input = Buffer.from(await file.arrayBuffer())
  } catch {
    throw new AssistantImageValidationError('invalid', 'The selected image could not be read.')
  }
  const detectedExtension = getUploadedImageExtension(file.type, input)
  if (!detectedExtension) {
    throw new AssistantImageValidationError('invalid', 'Choose a valid JPEG, PNG, or WebP image.')
  }

  const expected = supportedFormats[detectedExtension]
  let metadata: { format: string; width?: number; height?: number; pages?: number }
  try {
    metadata = await sharp(input, {
      failOn: 'error',
      limitInputPixels: maximumImagePixels,
      sequentialRead: true,
    }).metadata()
  } catch {
    throw new AssistantImageValidationError('invalid', 'The selected image is malformed or cannot be decoded.')
  }

  const { width, height } = metadata
  if (
    metadata.format !== expected.format
    || metadata.pages !== undefined && metadata.pages > 1
    || !Number.isInteger(width) || !Number.isInteger(height)
    || !width || !height
    || width > maximumImageSide || height > maximumImageSide
    || width * height > maximumImagePixels
  ) {
    throw new AssistantImageValidationError('invalid', 'The image format or dimensions are not supported.')
  }

  let normalized: Buffer
  try {
    normalized = await sharp(input, {
      failOn: 'error',
      limitInputPixels: maximumImagePixels,
      sequentialRead: true,
    })
      .rotate()
      .resize({
        width: maximumOutputSide,
        height: maximumOutputSide,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 82 })
      .toBuffer()
  } catch {
    throw new AssistantImageValidationError('invalid', 'The selected image is malformed or cannot be decoded.')
  }

  if (normalized.length === 0) {
    throw new AssistantImageValidationError('invalid', 'The selected image could not be normalized.')
  }
  const normalizedMetadata = await sharp(normalized).metadata()

  return {
    bytes: normalized,
    mimeType: 'image/jpeg',
    width: normalizedMetadata.width ?? width,
    height: normalizedMetadata.height ?? height,
    sourceFormat: expected.format,
  }
}
