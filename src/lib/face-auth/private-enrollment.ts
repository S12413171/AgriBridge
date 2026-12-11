export interface StoredFaceTemplate {
  encrypted_template: string
  encryption_nonce: string
  encryption_tag: string
  encryption_key_version: string
  model_version: string
  consent_version: string
}

export interface FaceTemplateVersions {
  encryptionKeyVersion: string
  modelVersion: string
  consentVersion: string
}

export interface EncryptedFaceTemplate {
  encryptedTemplate: Buffer
  encryptionNonce: Buffer
  encryptionTag: Buffer
}

export function decodePostgresBytea(value: string) {
  if (!/^\\x(?:[a-f0-9]{2})+$/i.test(value)) {
    throw new Error('Stored facial template encoding is invalid.')
  }
  return Buffer.from(value.slice(2), 'hex')
}

export function isCompatibleFaceTemplate(
  record: StoredFaceTemplate,
  versions: FaceTemplateVersions,
  decrypt: (encrypted: Buffer, nonce: Buffer, tag: Buffer) => number[],
) {
  if (
    record.encryption_key_version !== versions.encryptionKeyVersion
    || record.model_version !== versions.modelVersion
    || record.consent_version !== versions.consentVersion
  ) {
    return false
  }

  try {
    const embedding = decrypt(
      decodePostgresBytea(record.encrypted_template),
      decodePostgresBytea(record.encryption_nonce),
      decodePostgresBytea(record.encryption_tag),
    )
    if (embedding.length !== 512 || embedding.some((value) => !Number.isFinite(value))) {
      return false
    }
    const norm = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0))
    return Math.abs(norm - 1) <= 0.02
  } catch {
    return false
  }
}

export async function enrollFaceTemplateOnce(input: {
  hasExistingTemplate: () => Promise<boolean>
  captureEmbedding: () => Promise<number[]>
  encryptEmbedding: (embedding: number[]) => EncryptedFaceTemplate
  insertEncryptedTemplate: (template: EncryptedFaceTemplate) => Promise<void>
}) {
  if (await input.hasExistingTemplate()) {
    throw new Error('An existing template is present; refusing to replace it.')
  }

  const embedding = await input.captureEmbedding()
  if (
    embedding.length !== 512
    || embedding.some((value) => !Number.isFinite(value))
  ) {
    throw new Error('The local recognition pipeline returned an invalid embedding.')
  }

  const norm = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0))
  if (Math.abs(norm - 1) > 0.02) {
    throw new Error('The local recognition pipeline returned an invalid embedding.')
  }

  await input.insertEncryptedTemplate(input.encryptEmbedding(embedding))
}
