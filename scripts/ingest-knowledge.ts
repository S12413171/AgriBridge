import { loadEnvConfig } from '@next/env'
import { resolve } from 'node:path'
import {
  ingestApprovedKnowledge,
  previewApprovedKnowledge,
} from '../src/lib/ai/knowledge-ingestion'

interface Arguments {
  mode: 'dry-run' | 'ingest'
  identifiers: string[]
}

function parseArguments(values: string[]): Arguments {
  let mode: Arguments['mode'] = 'dry-run'
  let modeSelected = false
  const identifiers: string[] = []
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === '--dry-run' || value === '--ingest') {
      if (modeSelected) throw new Error('Choose either --dry-run or --ingest, not both.')
      mode = value === '--ingest' ? 'ingest' : 'dry-run'
      modeSelected = true
    } else if (value === '--id') {
      const identifier = values[index + 1]
      if (!identifier || identifier.startsWith('--')) throw new Error('--id requires a document identifier.')
      identifiers.push(identifier)
      index += 1
    } else if (value === '--help' || value === '-h') {
      console.log('Usage: npm run knowledge:ingest -- [--dry-run | --ingest] [--id DOCUMENT_IDENTIFIER]')
      process.exit(0)
    } else {
      throw new Error(`Unknown knowledge ingestion option: ${value}`)
    }
  }
  return { mode, identifiers: [...new Set(identifiers)] }
}

async function main() {
  loadEnvConfig(process.cwd())
  const args = parseArguments(process.argv.slice(2))
  const knowledgeBaseRoot = resolve(process.cwd(), 'knowledge-base')
  if (args.mode === 'dry-run') {
    const result = await previewApprovedKnowledge(knowledgeBaseRoot, { identifiers: args.identifiers })
    console.log(`Dry run passed: ${result.documents.length} approved document(s); no embeddings or database writes performed.`)
    for (const document of result.documents) {
      console.log([
        document.source.identifier,
        `file=${document.source.localFilePath}`,
        `bytes=${document.bytes}`,
        `sha256=${document.contentSha256}`,
        `chunks=${document.chunks.length}`,
        `preview="${document.chunks[0].content.slice(0, 160).replace(/\s+/g, ' ')}"`,
      ].join(' | '))
    }
    console.log(`Estimated embedding requests if changed: ${result.estimatedEmbeddingRequests}`)
    return
  }

  const result = await ingestApprovedKnowledge(knowledgeBaseRoot, { identifiers: args.identifiers })
  for (const document of result.results) {
    console.log(`${document.status}: ${document.identifier} (${document.chunkCount} chunks)`)
  }
  console.log(`Estimated embedding requests: ${result.estimatedEmbeddingRequests}`)
}

main().catch((error: unknown) => {
  console.error(`Knowledge ingestion failed: ${error instanceof Error ? error.message : 'Unexpected failure.'}`)
  process.exitCode = 1
})
