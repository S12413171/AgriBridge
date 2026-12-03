import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { KnowledgeCategory } from './types'

export type KnowledgeSourceStatus = 'candidate' | 'permission_pending' | 'approved' | 'ingested'

export interface KnowledgeSource {
  identifier: string
  title: string
  sourceOrganization: string
  sourceUrl: string | null
  publicationDate: string | null
  language: string
  category: KnowledgeCategory
  localFilePath: string | null
  documentVersion: string | null
  contentHash: string | null
  license: string
  reuseConditions: string
  sourceAvailability: 'verified_available' | 'not_retrievable' | 'unverified'
  status: KnowledgeSourceStatus
}

export interface KnowledgeManifest {
  version: 1
  categories: Array<{ id: KnowledgeCategory; title: string }>
  documents: KnowledgeSource[]
}

export interface ExtractedPage {
  pageNumber: number | null
  text: string
}

export interface KnowledgeChunk {
  chunkIdentifier: string
  chunkIndex: number
  content: string
  contentSha256: string
  pageNumber: number | null
  sectionHeading: string | null
}

export const knowledgeCategories: readonly KnowledgeCategory[] = [
  'vegetable_cultivation',
  'post_harvest_management',
  'produce_storage_transportation',
  'agricultural_quality_grading',
  'agricultural_marketing',
  'agribridge_platform_workflows',
]

const identifierPattern = /^[a-z0-9][a-z0-9-]*$/
const sha256Pattern = /^[a-f0-9]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

export function validateKnowledgeManifest(input: unknown): KnowledgeManifest {
  if (!isRecord(input) || input.version !== 1
    || !Array.isArray(input.categories) || !Array.isArray(input.documents)) {
    throw new Error('Knowledge manifest must contain version 1, categories, and documents.')
  }

  const categories = input.categories
  const categoryIds = new Set<string>()
  for (const category of categories) {
    if (!isRecord(category) || !knowledgeCategories.includes(category.id as KnowledgeCategory)
      || typeof category.title !== 'string' || !category.title.trim()
      || categoryIds.has(String(category.id))) {
      throw new Error('Knowledge manifest contains an invalid or duplicate category.')
    }
    categoryIds.add(String(category.id))
  }

  const identifiers = new Set<string>()
  for (const document of input.documents) {
    if (!isRecord(document)
      || typeof document.identifier !== 'string' || !identifierPattern.test(document.identifier)
      || identifiers.has(document.identifier)
      || typeof document.title !== 'string' || !document.title.trim()
      || typeof document.sourceOrganization !== 'string' || !document.sourceOrganization.trim()
      || !isNullableString(document.sourceUrl)
      || (document.sourceUrl !== null && !/^https?:\/\//.test(document.sourceUrl))
      || !isNullableString(document.publicationDate)
      || (document.publicationDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(document.publicationDate))
      || typeof document.language !== 'string'
      || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(document.language)
      || !knowledgeCategories.includes(document.category as KnowledgeCategory)
      || !isNullableString(document.localFilePath)
      || !isNullableString(document.documentVersion)
      || !isNullableString(document.contentHash)
      || (document.contentHash !== null && !sha256Pattern.test(document.contentHash))
      || typeof document.license !== 'string' || !document.license.trim()
      || typeof document.reuseConditions !== 'string' || !document.reuseConditions.trim()
      || !['verified_available', 'not_retrievable', 'unverified'].includes(String(document.sourceAvailability))
      || !['candidate', 'permission_pending', 'approved', 'ingested'].includes(String(document.status))) {
      throw new Error(`Knowledge manifest contains invalid metadata for document ${String(document?.identifier ?? '<unknown>')}.`)
    }
    identifiers.add(document.identifier)

    if (document.status === 'approved' || document.status === 'ingested') {
      if (typeof document.localFilePath !== 'string' || !document.localFilePath
        || typeof document.contentHash !== 'string' || !document.contentHash) {
        throw new Error(`Approved document ${document.identifier} requires a local file path and SHA-256 hash.`)
      }
    }
  }

  if (categoryIds.size !== knowledgeCategories.length
    || knowledgeCategories.some((category) => !categoryIds.has(category))) {
    throw new Error('Knowledge manifest must define every supported category exactly once.')
  }

  return {
    version: 1,
    categories: categories.map((category) => ({
      id: category.id as KnowledgeCategory,
      title: category.title as string,
    })),
    documents: input.documents.map((document) => document as KnowledgeSource),
  }
}

export function getApprovedSources(manifest: KnowledgeManifest): KnowledgeSource[] {
  return manifest.documents.filter((document) => document.status === 'approved')
}

export function resolveKnowledgeFile(knowledgeBaseRoot: string, localFilePath: string): string {
  if (isAbsolute(localFilePath) || localFilePath.includes('\\')
    || localFilePath.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe knowledge file path: ${localFilePath}`)
  }

  const base = resolve(knowledgeBaseRoot)
  const resolved = resolve(base, localFilePath)
  const relativePath = relative(base, resolved)
  if (!relativePath || relativePath.startsWith(`..${sep}`) || relativePath === '..' || isAbsolute(relativePath)) {
    throw new Error(`Knowledge file path escapes the knowledge-base directory: ${localFilePath}`)
  }
  return resolved
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

export function normalizeExtractedText(value: string): string {
  const normalized = value
    .replace(/^\uFEFF/, '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .normalize('NFC')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (!normalized || !/[\p{L}\p{N}]/u.test(normalized)) {
    throw new Error('Document extraction produced no usable text.')
  }
  return normalized
}

interface SectionBlock {
  pageNumber: number | null
  sectionHeading: string | null
  paragraphs: string[]
}

function splitLongParagraph(paragraph: string, maxCharacters: number): string[] {
  if (paragraph.length <= maxCharacters) return [paragraph]
  const sentences = paragraph.match(/[^.!?।]+[.!?।]?(?:\s+|$)/gu) ?? [paragraph]
  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    const words = sentence.trim().split(/\s+/)
    for (const word of words) {
      if (current && current.length + word.length + 1 > maxCharacters) {
        chunks.push(current)
        current = ''
      }
      current = current ? `${current} ${word}` : word
    }
  }
  if (current) chunks.push(current)
  return chunks
}

function getSectionBlocks(pages: readonly ExtractedPage[]): SectionBlock[] {
  const blocks: SectionBlock[] = []
  for (const page of pages) {
    let heading: string | null = null
    let paragraphLines: string[] = []
    const flush = () => {
      const paragraph = paragraphLines.join(' ').trim()
      if (paragraph) {
        const current = blocks[blocks.length - 1]
        if (current && current.pageNumber === page.pageNumber && current.sectionHeading === heading) {
          current.paragraphs.push(paragraph)
        } else {
          blocks.push({ pageNumber: page.pageNumber, sectionHeading: heading, paragraphs: [paragraph] })
        }
      }
      paragraphLines = []
    }

    for (const line of page.text.split('\n')) {
      const match = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/)
      if (match) {
        flush()
        heading = match[1].trim().slice(0, 500)
      } else if (!line.trim()) {
        flush()
      } else {
        paragraphLines.push(line.trim())
      }
    }
    flush()
  }
  return blocks
}

export function chunkKnowledgeDocument(
  identifier: string,
  pages: readonly ExtractedPage[],
  options: { chunkSizeTokens?: number; overlapTokens?: number } = {},
): KnowledgeChunk[] {
  if (!identifierPattern.test(identifier)) throw new Error('Document identifier is invalid.')
  const chunkSizeTokens = options.chunkSizeTokens ?? 500
  const overlapTokens = options.overlapTokens ?? 80
  if (!Number.isInteger(chunkSizeTokens) || chunkSizeTokens < 100 || chunkSizeTokens > 1000) {
    throw new Error('RAG_CHUNK_SIZE_TOKENS must be between 100 and 1000.')
  }
  if (!Number.isInteger(overlapTokens) || overlapTokens < 0 || overlapTokens > 200
    || overlapTokens >= chunkSizeTokens) {
    throw new Error('RAG_CHUNK_OVERLAP_TOKENS must be from 0 to 200 and less than chunk size.')
  }

  const maxCharacters = chunkSizeTokens * 4
  const overlapCharacters = overlapTokens * 4
  const chunks: KnowledgeChunk[] = []
  const seenContentHashes = new Set<string>()
  const blocks = getSectionBlocks(pages)
  if (!pages.some((page) => page.text.trim())) {
    throw new Error('Document extraction produced no usable text.')
  }

  for (const block of blocks) {
    const units = block.paragraphs.flatMap((paragraph) => splitLongParagraph(paragraph, maxCharacters))
    let current = ''
    let previousContent = ''
    const emit = () => {
      const content = normalizeExtractedText(current)
      const contentSha256 = sha256(content)
      current = ''
      if (seenContentHashes.has(contentSha256)) return
      seenContentHashes.add(contentSha256)
      const chunkIndex = chunks.length
      chunks.push({
        chunkIdentifier: sha256(`${identifier}\0${chunkIndex}\0${contentSha256}`),
        chunkIndex,
        content,
        contentSha256,
        pageNumber: block.pageNumber,
        sectionHeading: block.sectionHeading,
      })
      previousContent = content
    }

    for (const unit of units) {
      const next = current ? `${current}\n\n${unit}` : unit
      if (current && next.length > maxCharacters) {
        emit()
        const overlap = overlapCharacters > 0
          ? previousContent.slice(-overlapCharacters).trim()
          : ''
        current = overlap ? `${overlap}\n\n${unit}` : unit
      } else {
        current = next
      }
      while (current.length > maxCharacters) {
        const splitAt = current.lastIndexOf(' ', maxCharacters)
        const boundary = splitAt > 0 ? splitAt : maxCharacters
        const remainder = current.slice(boundary).trim()
        current = current.slice(0, boundary).trim()
        emit()
        current = remainder
      }
    }
    if (current) emit()
  }

  if (chunks.length === 0) throw new Error(`Document ${identifier} produced no knowledge chunks.`)
  return chunks
}

export function isValidEmbeddingVector(values: readonly number[], dimensions: number): boolean {
  return values.length === dimensions
    && values.every(Number.isFinite)
    && values.some((value) => value !== 0)
}
