import 'server-only'
import { embedQuery } from './embeddings'
import { getRagConfiguration } from './rag-configuration'
import { createKnowledgeRetriever, type RetrievalChunk } from './retrieval-core'
import { getSupabaseAdmin } from '../supabase/admin'

function isRetrievalChunk(value: unknown): value is RetrievalChunk {
  if (typeof value !== 'object' || value === null) return false
  const chunk = value as Record<string, unknown>
  return typeof chunk.chunk_id === 'string'
    && typeof chunk.chunk_identifier === 'string'
    && typeof chunk.document_id === 'string'
    && typeof chunk.document_identifier === 'string'
    && typeof chunk.chunk_index === 'number'
    && typeof chunk.content === 'string'
    && typeof chunk.document_title === 'string'
    && typeof chunk.source_organization === 'string'
    && (chunk.source_url === null || typeof chunk.source_url === 'string')
    && typeof chunk.local_file_path === 'string'
    && (chunk.publication_date === null || typeof chunk.publication_date === 'string')
    && typeof chunk.language === 'string'
    && typeof chunk.category === 'string'
    && (chunk.page_number === null || typeof chunk.page_number === 'number')
    && (chunk.section_heading === null || typeof chunk.section_heading === 'string')
    && typeof chunk.similarity === 'number'
}

export async function retrieveKnowledge(
  question: string,
  options: {
    category?: RetrievalChunk['category'] | readonly RetrievalChunk['category'][]
    topK?: number
    minSimilarity?: number
    maxContextCharacters?: number
  } = {},
) {
  const configuration = getRagConfiguration()
  const supabase = getSupabaseAdmin()
  const retriever = createKnowledgeRetriever({
    embeddingModel: configuration.embeddingModel,
    embedQuery,
    matchChunks: async ({ queryEmbedding, embeddingModel, matchCount, category, minSimilarity }) => {
      const { data, error } = await supabase.rpc('match_rag_knowledge_chunks', {
        p_query_embedding: `[${queryEmbedding.join(',')}]`,
        p_embedding_model: embeddingModel,
        p_match_count: matchCount,
        p_category: category,
        p_min_similarity: minSimilarity,
      })
      if (error) {
        throw new Error(`Knowledge retrieval RPC failed: ${error.message}`)
      }
      if (!Array.isArray(data) || !data.every(isRetrievalChunk)) {
        throw new Error('Knowledge retrieval RPC returned an invalid result shape.')
      }
      return data
    },
  })
  return retriever(question, {
    ...options,
    minSimilarity: options.minSimilarity ?? configuration.minimumSimilarity,
  })
}
