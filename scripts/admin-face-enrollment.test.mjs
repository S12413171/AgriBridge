import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decodePostgresBytea,
  enrollFaceTemplateOnce,
  isCompatibleFaceTemplate,
} from '../src/lib/face-auth/private-enrollment.ts'
import { decryptFaceEmbedding, encryptFaceEmbedding } from '../src/lib/face-auth/encryption.ts'

const userId = 'admin-user-id'
const versions = {
  encryptionKeyVersion: 'v1',
  modelVersion: 'buffalo_l-onnx-v1',
  consentVersion: 'face-consent-v1',
}
const embedding = [1, ...Array(511).fill(0)]

function bytea(value) {
  return `\\x${value.toString('hex')}`
}

test('private enrollment recognizes a compatible encrypted Buffalo-L template', () => {
  process.env.FACE_AUTH_ENCRYPTION_KEY = '00'.repeat(32)
  const encrypted = encryptFaceEmbedding(embedding, userId, versions.modelVersion)
  const record = {
    encrypted_template: bytea(encrypted.encryptedTemplate),
    encryption_nonce: bytea(encrypted.encryptionNonce),
    encryption_tag: bytea(encrypted.encryptionTag),
    encryption_key_version: versions.encryptionKeyVersion,
    model_version: versions.modelVersion,
    consent_version: versions.consentVersion,
  }

  assert.equal(
    isCompatibleFaceTemplate(record, versions, (ciphertext, nonce, tag) =>
      decryptFaceEmbedding(ciphertext, nonce, tag, userId, versions.modelVersion)),
    true,
  )
  assert.deepEqual(decodePostgresBytea(record.encrypted_template), encrypted.encryptedTemplate)
})

test('private enrollment treats owner, model, key, consent, and ciphertext mismatches as incompatible', () => {
  process.env.FACE_AUTH_ENCRYPTION_KEY = '00'.repeat(32)
  const encrypted = encryptFaceEmbedding(embedding, userId, versions.modelVersion)
  const record = {
    encrypted_template: bytea(encrypted.encryptedTemplate),
    encryption_nonce: bytea(encrypted.encryptionNonce),
    encryption_tag: bytea(encrypted.encryptionTag),
    encryption_key_version: versions.encryptionKeyVersion,
    model_version: versions.modelVersion,
    consent_version: versions.consentVersion,
  }

  assert.equal(
    isCompatibleFaceTemplate(record, { ...versions, modelVersion: 'other-model' }, () => embedding),
    false,
  )
  assert.equal(
    isCompatibleFaceTemplate(record, versions, (ciphertext, nonce, tag) =>
      decryptFaceEmbedding(ciphertext, nonce, tag, 'different-user', versions.modelVersion)),
    false,
  )
  assert.equal(
    isCompatibleFaceTemplate({ ...record, encrypted_template: '\\xzz' }, versions, () => embedding),
    false,
  )
})

test('private enrollment refuses to capture or replace an existing template', async () => {
  let captures = 0
  let inserts = 0
  await assert.rejects(
    enrollFaceTemplateOnce({
      hasExistingTemplate: async () => true,
      captureEmbedding: async () => {
        captures += 1
        return embedding
      },
      encryptEmbedding: () => { throw new Error('must not encrypt') },
      insertEncryptedTemplate: async () => { inserts += 1 },
    }),
    /refusing to replace/i,
  )
  assert.equal(captures, 0)
  assert.equal(inserts, 0)
})

test('private enrollment encrypts the validated embedding before database insertion', async () => {
  let inserted
  await enrollFaceTemplateOnce({
    hasExistingTemplate: async () => false,
    captureEmbedding: async () => embedding,
    encryptEmbedding: (value) => {
      assert.deepEqual(value, embedding)
      return {
        encryptedTemplate: Buffer.from('ciphertext'),
        encryptionNonce: Buffer.alloc(12),
        encryptionTag: Buffer.alloc(16),
      }
    },
    insertEncryptedTemplate: async (value) => { inserted = value },
  })
  assert.deepEqual(inserted.encryptedTemplate, Buffer.from('ciphertext'))
  assert.equal(Object.hasOwn(inserted, 'embedding'), false)
})

test('private enrollment rejects malformed embeddings before encryption or insertion', async () => {
  let encryptions = 0
  await assert.rejects(
    enrollFaceTemplateOnce({
      hasExistingTemplate: async () => false,
      captureEmbedding: async () => [0, 0],
      encryptEmbedding: () => {
        encryptions += 1
        throw new Error('must not encrypt')
      },
      insertEncryptedTemplate: async () => {},
    }),
    /invalid embedding/i,
  )
  assert.equal(encryptions, 0)
})
