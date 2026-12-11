import { loadEnvConfig } from '@next/env'
import { createClient } from '@supabase/supabase-js'
import { createInterface } from 'node:readline/promises'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { stdin, stdout } from 'node:process'
import { parseArgs } from 'node:util'
import { FACE_CONSENT_VERSION, FACE_MODEL_VERSION } from '../src/lib/face-auth/config'
import { decryptFaceEmbedding, encryptFaceEmbedding } from '../src/lib/face-auth/encryption'
import {
  enrollFaceTemplateOnce,
  isCompatibleFaceTemplate,
  type StoredFaceTemplate,
} from '../src/lib/face-auth/private-enrollment'

const ADMIN_EMAIL = 'admin@demo.com'
const OWNER_CONFIRMATION = `ENROLL ADMIN FACE: ${ADMIN_EMAIL}`

interface AdminProfile {
  id: string
  role: string
}

function requiredEnvironment(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required server environment variable: ${name}`)
  return value
}

function getClient() {
  return createClient(
    requiredEnvironment('NEXT_PUBLIC_SUPABASE_URL'),
    requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
}

async function loadAdminProfile(client: ReturnType<typeof getClient>): Promise<AdminProfile> {
  const { data, error } = await client
    .from('users')
    .select('id,role')
    .eq('email', ADMIN_EMAIL)
    .maybeSingle()
  if (error) throw new Error('Unable to verify the existing admin account.')
  if (!data || data.role !== 'admin' || typeof data.id !== 'string') {
    throw new Error('The existing admin@demo.com account was not found; no account was changed.')
  }
  return { id: data.id, role: data.role }
}

async function loadTemplate(client: ReturnType<typeof getClient>, userId: string) {
  const { data, error } = await client
    .from('face_verification_templates')
    .select('encrypted_template,encryption_nonce,encryption_tag,encryption_key_version,model_version,consent_version')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error('Unable to inspect the existing facial template.')
  return data as StoredFaceTemplate | null
}

function templateVersions() {
  return {
    encryptionKeyVersion: process.env.FACE_AUTH_KEY_VERSION || 'v1',
    modelVersion: FACE_MODEL_VERSION,
    consentVersion: FACE_CONSENT_VERSION,
  }
}

function isCompatible(record: StoredFaceTemplate, userId: string) {
  requiredEnvironment('FACE_AUTH_ENCRYPTION_KEY')
  const versions = templateVersions()
  return isCompatibleFaceTemplate(record, versions, (encrypted, nonce, tag) =>
    decryptFaceEmbedding(
      encrypted,
      nonce,
      tag,
      userId,
      versions.modelVersion,
    ))
}

function resolvePythonExecutable() {
  const configured = process.env.FACE_AUTH_PYTHON
  const executable = configured
    ? resolve(configured)
    : resolve('python-services/face-auth/.venv/Scripts/python.exe')
  if (!existsSync(executable)) {
    throw new Error('Face-service Python is not installed. Run the Python face-auth setup first.')
  }
  return executable
}

async function confirmOwnerEnrollment() {
  const prompt = createInterface({ input: stdin, output: stdout })
  try {
    const answer = await prompt.question(
      `This will enroll the existing ${ADMIN_EMAIL} account. Type exactly "${OWNER_CONFIRMATION}" to continue: `,
    )
    if (answer !== OWNER_CONFIRMATION) {
      throw new Error('Owner confirmation did not match; no template was created.')
    }
  } finally {
    prompt.close()
  }
}

function captureEmbedding() {
  const helper = resolve('python-services/face-auth/enroll_capture.py')
  const modelDir = process.env.FACE_AUTH_MODEL_DIR
    ? resolve(process.env.FACE_AUTH_MODEL_DIR)
    : resolve('models/buffalo_l')
  const args = [helper, '--model-dir', modelDir]

  const result = spawnSync(resolvePythonExecutable(), args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  })
  if (result.error) throw new Error('Unable to start the local webcam enrollment utility.')
  if (result.status !== 0) {
    const reason = result.stderr.trim().split(/\r?\n/).pop()
    throw new Error(reason || 'Local webcam enrollment was cancelled or failed.')
  }

  let embedding: unknown
  try {
    embedding = JSON.parse(result.stdout)
  } catch {
    throw new Error('The local webcam utility returned an invalid result.')
  }
  if (!Array.isArray(embedding) || embedding.length !== 512) {
    throw new Error('The local webcam utility returned an invalid embedding.')
  }
  return embedding.map((value) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('The local webcam utility returned an invalid embedding.')
    }
    return value
  })
}

async function checkTemplate(client: ReturnType<typeof getClient>, profile: AdminProfile) {
  const template = await loadTemplate(client, profile.id)
  if (!template) {
    console.log(`No facial template exists for ${ADMIN_EMAIL}.`)
    return
  }
  if (!isCompatible(template, profile.id)) {
    console.log(`An existing facial template for ${ADMIN_EMAIL} is incompatible or cannot be decrypted; it was not changed.`)
    return
  }
  console.log(`A compatible encrypted Buffalo-L facial template exists for ${ADMIN_EMAIL}; it was not changed.`)
}

async function enrollTemplate(client: ReturnType<typeof getClient>, profile: AdminProfile) {
  const currentTemplate = await loadTemplate(client, profile.id)
  if (currentTemplate) {
    const compatible = isCompatible(currentTemplate, profile.id)
    throw new Error(compatible
      ? 'A compatible template already exists; refusing to replace it.'
      : 'An existing incompatible template is present; refusing to replace it. Operator review is required.')
  }

  await confirmOwnerEnrollment()
  await enrollFaceTemplateOnce({
    hasExistingTemplate: async () => Boolean(await loadTemplate(client, profile.id)),
    captureEmbedding: async () => captureEmbedding(),
    encryptEmbedding: (embedding) => encryptFaceEmbedding(
      embedding,
      profile.id,
      FACE_MODEL_VERSION,
    ),
    insertEncryptedTemplate: async (encrypted) => {
      const { error } = await client
        .from('face_verification_templates')
        .insert({
          user_id: profile.id,
          encrypted_template: `\\x${encrypted.encryptedTemplate.toString('hex')}`,
          encryption_nonce: `\\x${encrypted.encryptionNonce.toString('hex')}`,
          encryption_tag: `\\x${encrypted.encryptionTag.toString('hex')}`,
          encryption_key_version: process.env.FACE_AUTH_KEY_VERSION || 'v1',
          model_version: FACE_MODEL_VERSION,
          consent_version: FACE_CONSENT_VERSION,
          consented_at: new Date().toISOString(),
          enrolled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_verified_at: null,
        })
      if (error?.code === '23505') {
        throw new Error('A facial template was added concurrently; refusing to replace it.')
      }
      if (error) throw new Error('Unable to store the encrypted facial template.')
    },
  })
  console.log(`The encrypted facial template was enrolled for ${ADMIN_EMAIL}. No photographs were stored.`)
}

export async function main() {
  loadEnvConfig(process.cwd())
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean', default: false },
      enroll: { type: 'boolean', default: false },
    },
  })
  if (values.check === values.enroll) {
    throw new Error('Choose exactly one mode: --check or --enroll.')
  }

  const client = getClient()
  const profile = await loadAdminProfile(client)
  if (values.check) await checkTemplate(client, profile)
  else await enrollTemplate(client, profile)
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Private facial enrollment failed.')
    process.exitCode = 1
  })
}
