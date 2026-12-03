import 'server-only'
import { realpath, readFile, stat } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { extractDocumentPages } from './document-extraction'
import { embedDocument } from './embeddings'
import {
  chunkKnowledgeDocument,
  getApprovedSources,
  resolveKnowledgeFile,
  sha256,
  validateKnowledgeManifest,
  type KnowledgeChunk,
  type KnowledgeSource,
} from './knowledge-base'
import { getRagConfiguration } from './rag-configuration'
import { getSupabaseAdmin } from '../supabase/admin'

const maxDocumentBytes = 20 * 1024 * 1024
const defaultChunkSizeTokens = 500
const defaultChunkOverlapTokens = 80
const defaultEmbeddingBatchSize = 16
const defaultEmbeddingConcurrency = 3

export interface PreparedKnowledgeDocument {
  source: KnowledgeSource
  absolutePath: string
  contentSha256: string
  bytes: number
  chunks: KnowledgeChunk[]
}

function getBoundedInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = Number(env[name]?.trim() || fallback)
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} through ${maximum}.`)
  }
  return value
}

function ensureContainedPath(root: string, candidate: string): void {
  const relativePath = relative(root, candidate)
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`)) {
    throw new Error('Knowledge file resolves outside the knowledge-base directory.')
  }
}

async function loadManifest(knowledgeBaseRoot: string) {
  const manifestBytes = await readFile(resolve(knowledgeBaseRoot, 'manifest.json'))
  let manifest: unknown
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new Error('Knowledge manifest is not valid JSON.')
  }
  return validateKnowledgeManifest(manifest)
}

export async function prepareKnowledgeDocument(
  source: KnowledgeSource,
  knowledgeBaseRoot: string,
  env: Record<string, string | undefined> = process.env,
): Promise<PreparedKnowledgeDocument> {
  if (source.status !== 'approved') {
    throw new Error(`Document ${source.identifier} is not approved for ingestion.`)
  }
  if (!source.localFilePath || !source.contentHash) {
    throw new Error(`Approved document ${source.identifier} is missing its file path or SHA-256 hash.`)
  }

  const configuredChunkSize = getBoundedInteger(
    env,
    'RAG_CHUNK_SIZE_TOKENS',
    defaultChunkSizeTokens,
    100,
    1000,
  )
  const configuredOverlap = getBoundedInteger(
    env,
    'RAG_CHUNK_OVERLAP_TOKENS',
    defaultChunkOverlapTokens,
    0,
    200,
  )
  if (configuredOverlap >= configuredChunkSize) {
    throw new Error('RAG_CHUNK_OVERLAP_TOKENS must be less than RAG_CHUNK_SIZE_TOKENS.')
  }

  const absolutePath = resolveKnowledgeFile(knowledgeBaseRoot, source.localFilePath)
  const [canonicalRoot, canonicalFile] = await Promise.all([
    realpath(knowledgeBaseRoot),
    realpath(absolutePath),
  ])
  ensureContainedPath(canonicalRoot, canonicalFile)

  const documentStats = await stat(canonicalFile)
  if (!documentStats.isFile()) throw new Error(`Document ${source.identifier} is not a regular file.`)
  if (documentStats.size === 0) throw new Error(`Document ${source.identifier} is empty.`)
  if (documentStats.size > maxDocumentBytes) {
    throw new Error(`Document ${source.identifier} exceeds the 20 MB extraction limit.`)
  }
  const documentBytes = await readFile(canonicalFile)
  if (documentBytes.length === 0) throw new Error(`Document ${source.identifier} is empty.`)
  if (documentBytes.length > maxDocumentBytes) {
    throw new Error(`Document ${source.identifier} exceeds the 20 MB extraction limit.`)
  }
  const contentSha256 = sha256(documentBytes)
  if (contentSha256 !== source.contentHash) {
    throw new Error(`SHA-256 mismatch for approved document ${source.identifier}.`)
  }

  const pages = await extractDocumentPages(canonicalFile)
  const chunks = chunkKnowledgeDocument(source.identifier, pages, {
    chunkSizeTokens: configuredChunkSize,
    overlapTokens: configuredOverlap,
  })
  return { source, absolutePath: canonicalFile, contentSha256, bytes: documentBytes.length, chunks }
}

async function embedInBatches(
  chunks: readonly KnowledgeChunk[],
  batchSize: number,
  concurrency: number,
): Promise<number[][]> {
  const embeddings: number[][] = []
  for (let offset = 0; offset < chunks.length; offset += batchSize) {
    const batch = chunks.slice(offset, offset + batchSize)
    const results = new Array<number[]>(batch.length)
    let nextIndex = 0
    const workers = Array.from({ length: Math.min(concurrency, batch.length) }, async () => {
      while (nextIndex < batch.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await embedDocument(batch[index].content)
      }
    })
    await Promise.all(workers)
    embeddings.push(...results)
  }
  return embeddings
}

export async function previewApprovedKnowledge(
  knowledgeBaseRoot: string,
  options: { identifiers?: readonly string[]; env?: Record<string, string | undefined> } = {},
) {
  const manifest = await loadManifest(knowledgeBaseRoot)
  const approved = getApprovedSources(manifest)
  const requested = options.identifiers?.length ? new Set(options.identifiers) : null
  const selected = requested
    ? approved.filter((source) => requested.has(source.identifier))
    : approved
  if (requested && selected.length !== requested.size) {
    const found = new Set(selected.map((source) => source.identifier))
    const missing = [...requested].filter((identifier) => !found.has(identifier))
    throw new Error(`Unknown or unapproved knowledge document(s): ${missing.join(', ')}`)
  }

  const documents: PreparedKnowledgeDocument[] = []
  for (const source of selected) {
    documents.push(await prepareKnowledgeDocument(source, knowledgeBaseRoot, options.env))
  }
  return {
    documents,
    estimatedEmbeddingRequests: documents.reduce((total, document) => total + document.chunks.length, 0),
  }
}

export async function ingestApprovedKnowledge(
  knowledgeBaseRoot: string,
  options: { identifiers?: readonly string[]; env?: Record<string, string | undefined> } = {},
) {
  const env = options.env ?? process.env
  if (env.RAG_MIGRATION_018_APPROVED !== 'true' || env.RAG_ALLOW_HOSTED_INGESTION !== 'true') {
    throw new Error(
      'Hosted ingestion is disabled. Set both RAG_MIGRATION_018_APPROVED=true and RAG_ALLOW_HOSTED_INGESTION=true only after owner approval and migration deployment.',
    )
  }

  const configuration = getRagConfiguration(env)
  const batchSize = getBoundedInteger(env, 'RAG_EMBEDDING_BATCH_SIZE', defaultEmbeddingBatchSize, 1, 64)
  const concurrency = getBoundedInteger(env, 'RAG_EMBEDDING_CONCURRENCY', defaultEmbeddingConcurrency, 1, 4)
  const prepared = await previewApprovedKnowledge(knowledgeBaseRoot, {
    identifiers: options.identifiers,
    env,
  })
  const supabase = getSupabaseAdmin()
  const results: Array<{ identifier: string; status: 'ingested' | 'unchanged'; chunkCount: number }> = []

  for (const document of prepared.documents) {
    const { data: existing, error: existingError } = await supabase
      .from('rag_knowledge_documents')
      .select('content_sha256,embedding_model')
      .eq('document_identifier', document.source.identifier)
      .maybeSingle()
    if (existingError) {
      throw new Error(`Unable to check existing document ${document.source.identifier}: ${existingError.message}`)
    }
    if (existing?.content_sha256 === document.contentSha256
      && existing.embedding_model === configuration.embeddingModel) {
      results.push({
        identifier: document.source.identifier,
        status: 'unchanged',
        chunkCount: document.chunks.length,
      })
      continue
    }

    const embeddings = await embedInBatches(document.chunks, batchSize, concurrency)
    const pChunks = document.chunks.map((chunk, index) => ({
      chunk_identifier: chunk.chunkIdentifier,
      chunk_index: chunk.chunkIndex,
      content: chunk.content,
      content_sha256: chunk.contentSha256,
      embedding_model: configuration.embeddingModel,
      embedding: `[${embeddings[index].join(',')}]`,
      page_number: chunk.pageNumber,
      section_heading: chunk.sectionHeading,
    }))
    const { error: ingestionError } = await supabase.rpc('ingest_rag_knowledge_document', {
      p_document_identifier: document.source.identifier,
      p_title: document.source.title,
      p_source_organization: document.source.sourceOrganization,
      p_source_url: document.source.sourceUrl,
      p_local_file_path: document.source.localFilePath,
      p_publication_date: document.source.publicationDate,
      p_language: document.source.language,
      p_category: document.source.category,
      p_document_version: document.source.documentVersion,
      p_content_sha256: document.contentSha256,
      p_embedding_model: configuration.embeddingModel,
      p_chunks: pChunks,
    })
    if (ingestionError) {
      throw new Error(`Atomic ingestion failed for ${document.source.identifier}: ${ingestionError.message}`)
    }
    results.push({
      identifier: document.source.identifier,
      status: 'ingested',
      chunkCount: document.chunks.length,
    })
  }

  return { results, estimatedEmbeddingRequests: prepared.estimatedEmbeddingRequests }
}
