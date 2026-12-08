export type KnowledgeCategory =
  | 'vegetable_cultivation'
  | 'post_harvest_management'
  | 'produce_storage_transportation'
  | 'agricultural_quality_grading'
  | 'agricultural_marketing'
  | 'agribridge_platform_workflows'

export type AssistantQueryKind =
  | 'agricultural_knowledge'
  | 'platform_knowledge'
  | 'live_platform'
  | 'combined'
  | 'image_interpretation'
  | 'market_prices'
  | 'unsupported'

export type AssistantRole = 'anonymous' | 'buyer' | 'farmer' | 'admin'

export interface KnowledgeDocument {
  identifier: string
  title: string
  sourceOrganization: string
  sourceUrl: string | null
  publicationDate: string | null
  language: string
  category: KnowledgeCategory
  localFilePath: string
  documentVersion: string | null
  contentHash: string
}

export interface KnowledgeChunk {
  identifier: string
  documentIdentifier: string
  chunkIndex: number
  content: string
  contentHash: string
  embeddingModel: string
  embedding: readonly number[]
  pageNumber?: number | null
  sectionHeading?: string | null
}

export interface RetrievedPassage {
  chunkIdentifier: string
  documentIdentifier: string
  content: string
  similarity: number
  category: KnowledgeCategory
  source: SourceCitation
}

export interface SourceCitation {
  documentIdentifier: string
  title: string
  sourceOrganization: string
  sourceUrl: string | null
  localFilePath: string
  publicationDate: string | null
  pageNumber: number | null
  sectionHeading: string | null
}

export interface AssistantRequest {
  question: string
  queryKind?: AssistantQueryKind
  knowledgeCategory?: KnowledgeCategory
}

export interface PlatformResultField {
  name: string
  value: string | number | boolean | null
}

export interface PlatformResultRecord {
  label: string
  fields: readonly PlatformResultField[]
}

export interface RoleAwarePlatformQueryResult {
  role: AssistantRole
  queryKind: AssistantQueryKind
  summary: string
  records: readonly PlatformResultRecord[]
  retrievedAt: string
}

export interface AssistantCitation {
  evidenceId: string
  sourceType: 'knowledge' | 'platform' | 'page_guidance' | 'image_observation'
  title: string
  documentIdentifier?: string
  sourceOrganization?: string
  sourceUrl?: string | null
  sectionHeading?: string | null
  pageNumber?: number | null
}

export interface AssistantResponse {
  status: 'answered' | 'insufficient_evidence' | 'unsupported'
  queryKind: AssistantQueryKind
  answer: string
  citations: readonly AssistantCitation[]
  platformResult?: RoleAwarePlatformQueryResult
}
