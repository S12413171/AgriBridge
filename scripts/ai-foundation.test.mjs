import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function loadTypeScriptModule(path) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

const configuration = await loadTypeScriptModule('../src/lib/ai/configuration.ts')
const errors = await loadTypeScriptModule('../src/lib/ai/errors.ts')

test('Gemini configuration applies defaults and validates configured dimensions', () => {
  assert.deepEqual(configuration.getGeminiConfiguration({}), {
    generationModel: 'gemini-3.5-flash-lite',
    embeddingModel: 'gemini-embedding-001',
    embeddingDimensions: 768,
    requestTimeoutMs: 20000,
  })
  assert.equal(configuration.getGeminiConfiguration({
    GEMINI_GENERATION_MODEL: 'gemini-custom-flash',
    GEMINI_EMBEDDING_MODEL: 'gemini-custom-embed',
    GEMINI_EMBEDDING_DIMENSIONS: '1536',
    GEMINI_REQUEST_TIMEOUT_MS: '30000',
  }).embeddingDimensions, 1536)
  assert.throws(
    () => configuration.getGeminiConfiguration({ GEMINI_EMBEDDING_DIMENSIONS: '0' }),
    /GEMINI_EMBEDDING_DIMENSIONS/,
  )
})

test('Gemini errors map known status codes to safe messages without upstream details', () => {
  const apiError = Object.assign(new Error('do not expose this key or response body'), { status: 429 })
  const mapped = errors.toGeminiServiceError(apiError)
  assert.equal(mapped.category, 'quota_exceeded')
  assert.doesNotMatch(mapped.message, /do not expose|key or response body/)
  assert.equal(errors.toGeminiServiceError(Object.assign(new Error('not found'), { status: 404 })).category, 'model_unavailable')
  assert.equal(errors.toGeminiServiceError(Object.assign(new Error('timeout'), { status: 408 })).category, 'timeout')
})

test('bounded retry retries transient failures once but never retries quota responses', async () => {
  let attempts = 0
  const result = await errors.withBoundedRetry(async () => {
    attempts += 1
    if (attempts === 1) throw Object.assign(new Error('temporary'), { status: 503 })
    return 'ok'
  }, { delayMs: 0 })
  assert.equal(result, 'ok')
  assert.equal(attempts, 2)

  attempts = 0
  await assert.rejects(() => errors.withBoundedRetry(async () => {
    attempts += 1
    throw Object.assign(new Error('quota'), { status: 429 })
  }, { delayMs: 0 }), { category: 'quota_exceeded' })
  assert.equal(attempts, 1)

  attempts = 0
  await assert.rejects(() => errors.withBoundedRetry(async () => {
    attempts += 1
    throw Object.assign(new Error('timeout'), { name: 'AbortError' })
  }, { delayMs: 0 }), { category: 'timeout' })
  assert.equal(attempts, 1)
})

test('knowledge manifest separates permission-pending sources from approved original guides', async () => {
  const [manifest, schema, migration] = await Promise.all([
    readFile(new URL('../knowledge-base/manifest.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../knowledge-base/manifest.schema.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../supabase/migrations/018_rag_knowledge_base.sql', import.meta.url), 'utf8'),
  ])
  const categoryIds = manifest.categories.map((category) => category.id)
  const requiredDocumentFields = schema.$defs.document.required
  assert.equal(new Set(categoryIds).size, 6)
  assert.equal(schema.properties.documents.items.$ref, '#/$defs/document')
  assert.ok(manifest.documents.length > 0)
  assert.ok(manifest.documents.every((document) => (
    requiredDocumentFields.every((field) => Object.hasOwn(document, field))
    && categoryIds.includes(document.category)
  )))
  const externalSources = manifest.documents.filter((document) => !document.identifier.startsWith('agribridge-'))
  const platformGuides = manifest.documents.filter((document) => document.identifier.startsWith('agribridge-'))
  assert.ok(externalSources.length >= 8)
  assert.ok(externalSources.every((document) => (
    ['permission_pending', 'candidate'].includes(document.status)
    && document.localFilePath === null
    && document.contentHash === null
  )))
  const cgiarCandidate = externalSources.find(
    (document) => document.identifier === 'cgiar-tomato-postharvest-benin-presentation-2023',
  )
  assert.equal(cgiarCandidate?.status, 'candidate')
  assert.equal(platformGuides.length, 3)
  assert.ok(platformGuides.every((document) => (
    document.status === 'approved'
    && document.localFilePath?.startsWith('documents/agribridge_platform_workflows/')
    && /^[a-f0-9]{64}$/.test(document.contentHash)
  )))
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /extensions\.vector\(768\)/)
  assert.match(migration, /SECURITY INVOKER/)
  assert.match(migration, /p_embedding_model/)
  assert.match(migration, /rag_knowledge_chunks_nonzero_embedding/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.rag_knowledge_documents/)

  const report = await readFile(new URL('../RAG_IMPLEMENTATION_REPORT.md', import.meta.url), 'utf8')
  const reportMigration = report.match(/```sql\r?\n([\s\S]*?)\r?\n```/)
  assert.ok(reportMigration)
  const normalizeNewlines = (value) => value.replace(/\r\n/g, '\n').trim()
  assert.equal(normalizeNewlines(reportMigration[1]), normalizeNewlines(migration))
})
