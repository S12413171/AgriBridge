import 'server-only'

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const AES_GCM_IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16

function getEncryptionKey() {
  const configured = process.env.FACE_AUTH_ENCRYPTION_KEY
  if (!configured) throw new Error('FACE_AUTH_ENCRYPTION_KEY is not configured.')

  const key = /^[0-9a-fA-F]{64}$/.test(configured)
    ? Buffer.from(configured, 'hex')
    : Buffer.from(configured, 'base64')
  if (key.length !== 32) {
    throw new Error('FACE_AUTH_ENCRYPTION_KEY must contain exactly 32 bytes.')
  }
  return key
}

function associatedData(userId: string, modelVersion: string) {
  return Buffer.from(`agribridge:face-template:v1:${userId}:${modelVersion}`, 'utf8')
}

export function encryptFaceEmbedding(
  embedding: number[],
  userId: string,
  modelVersion: string,
) {
  const nonce = randomBytes(AES_GCM_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', getEncryptionKey(), nonce)
  cipher.setAAD(associatedData(userId, modelVersion))
  const plaintext = Buffer.from(new Float32Array(embedding).buffer)
  const encryptedTemplate = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const encryptionTag = cipher.getAuthTag()
  if (encryptionTag.length !== AES_GCM_TAG_BYTES) {
    throw new Error('Unexpected AES-GCM authentication tag length.')
  }
  return {
    encryptedTemplate,
    encryptionNonce: nonce,
    encryptionTag,
  }
}

export function decryptFaceEmbedding(
  encryptedTemplate: Buffer,
  encryptionNonce: Buffer,
  encryptionTag: Buffer,
  userId: string,
  modelVersion: string,
) {
  if (encryptionNonce.length !== AES_GCM_IV_BYTES || encryptionTag.length !== AES_GCM_TAG_BYTES) {
    throw new Error('Stored facial template encryption metadata is invalid.')
  }
  const decipher = createDecipheriv('aes-256-gcm', getEncryptionKey(), encryptionNonce)
  decipher.setAAD(associatedData(userId, modelVersion))
  decipher.setAuthTag(encryptionTag)
  const plaintext = Buffer.concat([decipher.update(encryptedTemplate), decipher.final()])
  if (plaintext.length !== 512 * Float32Array.BYTES_PER_ELEMENT) {
    throw new Error('Decrypted facial template has an invalid length.')
  }
  return Array.from(new Float32Array(
    plaintext.buffer,
    plaintext.byteOffset,
    plaintext.byteLength / Float32Array.BYTES_PER_ELEMENT,
  ))
}
