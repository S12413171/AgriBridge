import type { KnowledgeCategory } from './types'

export interface RetrievalChunk {
  chunk_id: string
  chunk_identifier: string
  document_id: string
  document_identifier: string
  chunk_index: number
  content: string
  document_title: string
  source_organization: string
  source_url: string | null
  local_file_path: string
  publication_date: string | null
  language: string
  category: KnowledgeCategory
  page_number: number | null
  section_heading: string | null
  similarity: number
}

export interface KnowledgeCitation {
  documentIdentifier: string
  title: string
  sourceOrganization: string
  sourceUrl: string | null
  localFilePath: string
  publicationDate: string | null
  pageNumber: number | null
  sectionHeading: string | null
}

export interface RetrievedKnowledgePassage extends RetrievalChunk {
  citation: KnowledgeCitation
}

export interface RetrievalOptions {
  category?: KnowledgeCategory | readonly KnowledgeCategory[]
  topK?: number
  minSimilarity?: number
  maxContextCharacters?: number
}

export interface RetrievalDependencies {
  embeddingModel: string
  embedQuery(question: string): Promise<number[]>
  matchChunks(input: {
    queryEmbedding: number[]
    embeddingModel: string
    matchCount: number
    category: KnowledgeCategory | null
    minSimilarity: number
  }): Promise<RetrievalChunk[]>
}

export interface RetrievalResult {
  hasRelevantResults: boolean
  reason: 'found' | 'no_relevant_results'
  passages: RetrievedKnowledgePassage[]
  citations: KnowledgeCitation[]
  context: string
}

function normalizePassage(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function isRedundant(candidate: string, accepted: string[]): boolean {
  const normalized = normalizePassage(candidate)
  if (!normalized) return true
  const words = new Set(normalized.split(/\s+/))
  for (const previous of accepted) {
    const other = normalizePassage(previous)
    if (normalized === other) return true
    const otherWords = new Set(other.split(/\s+/))
    const intersection = [...words].filter((word) => otherWords.has(word)).length
    const union = new Set([...words, ...otherWords]).size
    if (union > 0 && intersection / union >= 0.82) return true
  }
  return false
}

function validateSimilarityThreshold(value: number): void {
  if (!Number.isFinite(value) || value < -1 || value > 1) {
    throw new Error('RAG_MIN_SIMILARITY must be a finite number from -1 through 1.')
  }
}

export function createKnowledgeRetriever(dependencies: RetrievalDependencies) {
  return async function retrieveKnowledge(
    question: string,
    options: RetrievalOptions = {},
  ): Promise<RetrievalResult> {
    const query = question.trim()
    if (!query || query.length > 30000) {
      throw new Error('Knowledge question must contain 1 to 30000 characters.')
    }
    const topK = options.topK ?? 8
    const minSimilarity = options.minSimilarity ?? 0.3
    const maxContextCharacters = options.maxContextCharacters ?? 10000
    validateSimilarityThreshold(minSimilarity)
    if (!Number.isInteger(topK) || topK < 1 || topK > 20) {
      throw new Error('Knowledge retrieval topK must be between 1 and 20.')
    }
    if (!Number.isInteger(maxContextCharacters) || maxContextCharacters < 500 || maxContextCharacters > 20000) {
      throw new Error('Knowledge context limit must be between 500 and 20000 characters.')
    }

    const queryEmbedding = await dependencies.embedQuery(query)
    if (queryEmbedding.length !== 768 || queryEmbedding.some((value) => !Number.isFinite(value))
      || queryEmbedding.every((value) => value === 0)) {
      throw new Error('Query embedding must contain 768 finite, non-zero values.')
    }

    const categories = options.category
      ? Array.isArray(options.category) ? [...options.category] : [options.category]
      : [null]
    if (categories.length > 3 || new Set(categories).size !== categories.length) {
      throw new Error('Knowledge retrieval accepts at most three unique categories.')
    }
    const matchGroups = await Promise.all(categories.map((category) => dependencies.matchChunks({
      queryEmbedding,
      embeddingModel: dependencies.embeddingModel,
      matchCount: Math.min(topK * 3, 20),
      category,
      minSimilarity,
    })))
    const matches = [...new Map(
      matchGroups.flat().map((match) => [match.chunk_id, match]),
    ).values()].sort((left, right) => (
      right.similarity - left.similarity
      || left.document_identifier.localeCompare(right.document_identifier)
      || left.chunk_index - right.chunk_index
    ))

    const acceptedContent: string[] = []
    const passages: RetrievedKnowledgePassage[] = []
    const passagesPerDocument = new Map<string, number>()
    let context = ''
    for (const match of matches) {
      const documentPassageCount = passagesPerDocument.get(match.document_identifier) ?? 0
      if (!Number.isFinite(match.similarity) || match.similarity < minSimilarity
        || !match.content.trim() || documentPassageCount >= 2
        || isRedundant(match.content, acceptedContent)) {
        continue
      }
      const nextContext = context
        ? `${context}\n\n---\n\n${match.content}`
        : match.content
      if (nextContext.length > maxContextCharacters) continue

      acceptedContent.push(match.content)
      passagesPerDocument.set(match.document_identifier, documentPassageCount + 1)
      context = nextContext
      passages.push({
        ...match,
        citation: {
          documentIdentifier: match.document_identifier,
          title: match.document_title,
          sourceOrganization: match.source_organization,
          sourceUrl: match.source_url,
          localFilePath: match.local_file_path,
          publicationDate: match.publication_date,
          pageNumber: match.page_number,
          sectionHeading: match.section_heading,
        },
      })
      if (passages.length === topK) break
    }

    const citations = passages.map((passage) => passage.citation)
    return {
      hasRelevantResults: passages.length > 0,
      reason: passages.length > 0 ? 'found' : 'no_relevant_results',
      passages,
      citations,
      context,
    }
  }
}
