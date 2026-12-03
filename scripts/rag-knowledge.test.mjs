import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'

async function loadTypeScriptModule(path, replacements = {}) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  let transformed = source
  for (const [specifier, replacement] of Object.entries(replacements)) {
    transformed = transformed.replaceAll(`'${specifier}'`, `'${replacement}'`)
  }
  const { outputText } = ts.transpileModule(transformed, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

const knowledge = await loadTypeScriptModule('../src/lib/ai/knowledge-base.ts')
const retrieval = await loadTypeScriptModule('../src/lib/ai/retrieval-core.ts')
const configurationSource = await readFile(new URL('../src/lib/ai/configuration.ts', import.meta.url), 'utf8')
const compiledConfiguration = ts.transpileModule(configurationSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const configurationModuleUrl = `data:text/javascript;base64,${Buffer.from(compiledConfiguration).toString('base64')}`
const ragConfiguration = await loadTypeScriptModule('../src/lib/ai/rag-configuration.ts', {
  './configuration': configurationModuleUrl,
})
const root = fileURLToPath(new URL('../', import.meta.url))

test('manifest validation approves only complete local guides and leaves external candidates pending', async () => {
  const manifest = JSON.parse(await readFile(new URL('../knowledge-base/manifest.json', import.meta.url), 'utf8'))
  const validated = knowledge.validateKnowledgeManifest(manifest)
  const approved = knowledge.getApprovedSources(validated)
  assert.deepEqual(approved.map((source) => source.identifier), [
    'agribridge-farmer-user-guide',
    'agribridge-buyer-user-guide',
    'agribridge-administrator-user-guide',
  ])
  const externalSources = validated.documents.filter((source) => !source.identifier.startsWith('agribridge-'))
  assert.ok(externalSources.every((source) => (
    ['permission_pending', 'candidate'].includes(source.status)
    && source.localFilePath === null
    && source.contentHash === null
  )))
  const cgiarCandidate = externalSources.find(
    (source) => source.identifier === 'cgiar-tomato-postharvest-benin-presentation-2023',
  )
  assert.equal(cgiarCandidate?.status, 'candidate')
  const invalid = structuredClone(manifest)
  invalid.documents[0].identifier = 'bad identifier'
  assert.throws(() => knowledge.validateKnowledgeManifest(invalid), /invalid metadata/)
})

test('knowledge paths reject traversal and chunk identifiers remain stable with page and section metadata', () => {
  const base = fileURLToPath(new URL('../knowledge-base', import.meta.url))
  assert.throws(() => knowledge.resolveKnowledgeFile(base, '../.env.local'), /Unsafe/)
  assert.throws(() => knowledge.resolveKnowledgeFile(base, 'documents\\secret.md'), /Unsafe/)

  const text = `## Storage\n\n${'Tomato handling should preserve the quality of the harvested produce. '.repeat(24)}`
  const pages = [{ pageNumber: 7, text }]
  const first = knowledge.chunkKnowledgeDocument('test-document', pages, {
    chunkSizeTokens: 100,
    overlapTokens: 20,
  })
  const repeated = knowledge.chunkKnowledgeDocument('test-document', pages, {
    chunkSizeTokens: 100,
    overlapTokens: 20,
  })
  assert.ok(first.length > 1)
  assert.deepEqual(first, repeated)
  assert.ok(first.every((chunk) => chunk.pageNumber === 7 && chunk.sectionHeading === 'Storage'))
  assert.equal(new Set(first.map((chunk) => chunk.chunkIdentifier)).size, first.length)
  assert.throws(
    () => knowledge.chunkKnowledgeDocument('test-document', [{ pageNumber: null, text: '   ' }]),
    /no usable text/,
  )
  assert.throws(
    () => knowledge.chunkKnowledgeDocument('test-document', pages, { chunkSizeTokens: 50 }),
    /between 100 and 1000/,
  )
})

test('embedding vector validation rejects wrong dimensions, non-finite values, and zero vectors', () => {
  assert.equal(knowledge.isValidEmbeddingVector([1, 2, 3], 3), true)
  assert.equal(knowledge.isValidEmbeddingVector([0, 0, 0], 3), false)
  assert.equal(knowledge.isValidEmbeddingVector([1, Number.NaN, 3], 3), false)
  assert.equal(knowledge.isValidEmbeddingVector([1, 2], 3), false)
})

test('RAG configuration pins the approved model and validates the tunable similarity threshold', () => {
  assert.equal(ragConfiguration.getRagConfiguration({}).minimumSimilarity, 0.3)
  assert.throws(
    () => ragConfiguration.getRagConfiguration({ RAG_MIN_SIMILARITY: '1.1' }),
    /RAG_MIN_SIMILARITY/,
  )
  assert.throws(
    () => ragConfiguration.getRagConfiguration({ GEMINI_EMBEDDING_DIMENSIONS: '1536' }),
    /exactly 768/,
  )
})

test('retrieval passes model, category and threshold; returns citation metadata and bounds context', async () => {
  const vector = Array(768).fill(0.25)
  const sharedChunk = {
    chunk_id: 'chunk-a',
    chunk_identifier: 'a'.repeat(64),
    document_id: 'doc-1',
    document_identifier: 'agribridge-farmer-user-guide',
    chunk_index: 0,
    content: 'Farmers review incoming orders and update eligible fulfillment statuses.',
    document_title: 'AgriBridge Farmer User Guide',
    source_organization: 'AgriBridge project documentation',
    source_url: null,
    local_file_path: 'documents/agribridge_platform_workflows/farmer-user-guide.md',
    publication_date: null,
    language: 'en',
    category: 'agribridge_platform_workflows',
    page_number: null,
    section_heading: 'Incoming orders',
    similarity: 0.78,
  }
  let matchInput
  const retrieve = retrieval.createKnowledgeRetriever({
    embeddingModel: 'gemini-embedding-001',
    embedQuery: async () => vector,
    matchChunks: async (input) => {
      matchInput = input
      return [
        sharedChunk,
        { ...sharedChunk, chunk_id: 'duplicate', chunk_identifier: 'b'.repeat(64) },
        { ...sharedChunk, chunk_id: 'below-threshold', content: 'Low similarity passage.', similarity: 0.2 },
        {
          ...sharedChunk,
          chunk_id: 'second',
          chunk_identifier: 'c'.repeat(64),
          content: 'A distinct, relevant passage about buyer receipts.',
          similarity: 0.68,
        },
      ]
    },
  })
  const result = await retrieve('How do farmers track incoming orders?', {
    category: 'agribridge_platform_workflows',
    topK: 5,
    minSimilarity: 0.3,
    maxContextCharacters: 1000,
  })
  assert.equal(matchInput.embeddingModel, 'gemini-embedding-001')
  assert.equal(matchInput.category, 'agribridge_platform_workflows')
  assert.equal(matchInput.minSimilarity, 0.3)
  assert.equal(matchInput.matchCount, 15)
  assert.equal(result.hasRelevantResults, true)
  assert.equal(result.passages.length, 2)
  assert.equal(result.citations[0].sourceUrl, null)
  assert.equal(result.citations[0].localFilePath, sharedChunk.local_file_path)
  assert.equal(result.citations[0].sectionHeading, 'Incoming orders')
  assert.ok(result.context.length <= 1000)
})

test('retrieval explicitly returns no-results and rejects zero query embeddings', async () => {
  const empty = retrieval.createKnowledgeRetriever({
    embeddingModel: 'gemini-embedding-001',
    embedQuery: async () => Array(768).fill(1),
    matchChunks: async () => [],
  })
  assert.deepEqual(await empty('unrelated request'), {
    hasRelevantResults: false,
    reason: 'no_relevant_results',
    passages: [],
    citations: [],
    context: '',
  })

  const invalid = retrieval.createKnowledgeRetriever({
    embeddingModel: 'gemini-embedding-001',
    embedQuery: async () => Array(768).fill(0),
    matchChunks: async () => [],
  })
  await assert.rejects(() => invalid('query'), /768 finite, non-zero/)
})

test('migration statically protects model, dimensions, zero vectors, metadata, atomic replacement and access', async () => {
  const migration = await readFile(new URL('../supabase/migrations/018_rag_knowledge_base.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions/)
  assert.match(migration, /extensions\.vector\(768\)/)
  assert.match(migration, /rag_knowledge_chunks_nonzero_embedding/)
  assert.match(migration, /query embedding must not be a zero vector/)
  assert.match(migration, /c\.embedding_model = p_embedding_model/)
  assert.match(migration, /d\.embedding_model = p_embedding_model/)
  assert.match(migration, /page_number INTEGER/)
  assert.match(migration, /section_heading TEXT/)
  assert.match(migration, /SECURITY INVOKER/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.rag_knowledge_chunks/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.match_rag_knowledge_chunks/)
  assert.doesNotMatch(migration, /CREATE INDEX[^;]+USING\s+HNSW/i)

  const replacement = migration.indexOf('DELETE FROM public.rag_knowledge_chunks')
  const insert = migration.indexOf('INSERT INTO public.rag_knowledge_chunks', replacement)
  assert.ok(replacement > migration.indexOf('ON CONFLICT (document_identifier) DO UPDATE'))
  assert.ok(insert > replacement)
  assert.match(migration, /BEGIN;/)
  assert.match(migration, /COMMIT;/)
})

test('labelled retrieval set covers English, Hindi, all roles, agriculture, and no-answer cases', async () => {
  const [evaluationText, manifestText] = await Promise.all([
    readFile(new URL('../knowledge-base/retrieval-evaluation.json', import.meta.url), 'utf8'),
    readFile(new URL('../knowledge-base/manifest.json', import.meta.url), 'utf8'),
  ])
  const evaluation = JSON.parse(evaluationText)
  const manifest = JSON.parse(manifestText)
  const identifiers = new Set(manifest.documents.map((document) => document.identifier))
  assert.ok(evaluation.cases.some((item) => item.language === 'hi'))
  assert.ok(evaluation.cases.some((item) => item.irrelevant))
  assert.ok(evaluation.cases.some((item) => item.category === 'vegetable_cultivation'))
  for (const item of evaluation.cases) {
    for (const identifier of item.expectedDocumentIdentifiers) assert.ok(identifiers.has(identifier))
  }
})

test('ingestion dry-run extracts approved files without requiring embedding credentials or database flags', () => {
  const result = spawnSync(process.execPath, [
    '--conditions=react-server',
    '--import',
    'tsx',
    'scripts/ingest-knowledge.ts',
    '--dry-run',
  ], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GEMINI_API_KEY: '',
      RAG_ALLOW_HOSTED_INGESTION: '',
      RAG_MIGRATION_018_APPROVED: '',
    },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /3 approved document\(s\); no embeddings or database writes performed/)
  assert.match(result.stdout, /Estimated embedding requests if changed:/)
  assert.match(result.stdout, /agribridge-farmer-user-guide/)
})

test('actual ingestion refuses to start without both owner approval gates', () => {
  const result = spawnSync(process.execPath, [
    '--conditions=react-server',
    '--import',
    'tsx',
    'scripts/ingest-knowledge.ts',
    '--ingest',
    '--id',
    'agribridge-farmer-user-guide',
  ], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GEMINI_API_KEY: '',
      RAG_ALLOW_HOSTED_INGESTION: '',
      RAG_MIGRATION_018_APPROVED: '',
    },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Hosted ingestion is disabled/)
})
