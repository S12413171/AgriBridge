import 'server-only'

export const FACE_MODEL_VERSION = 'buffalo_l-onnx-v1'
export const FACE_CONSENT_VERSION = 'face-consent-v1'
export const FACE_CHALLENGE_TTL_MS = 2 * 60 * 1000
export const FACE_CHALLENGE_WINDOW_MS = 10 * 60 * 1000

export function faceAuthEnabled() {
  return process.env.FACE_AUTH_ENABLED === 'true'
}

export function getFaceServiceConfig() {
  const serviceUrl = process.env.FACE_AUTH_SERVICE_URL
  const serviceToken = process.env.FACE_AUTH_SERVICE_TOKEN
  if (!serviceUrl || !serviceToken) {
    throw new Error('Face verification service configuration is incomplete.')
  }
  return {
    serviceUrl: serviceUrl.replace(/\/+$/, ''),
    serviceToken,
  }
}
