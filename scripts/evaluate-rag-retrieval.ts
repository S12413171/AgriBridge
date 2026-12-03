import { loadEnvConfig } from '@next/env'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { retrieveKnowledge } from '../src/lib/ai/retrieval'
import { getRagConfiguration } from '../src/lib/ai/rag-configuration'
import { getApprovedSources, knowledgeCategories, validateKnowledgeManifest } from '../src/lib/ai/knowledge-base'
import {
  calibrateMinimumSimilarity,
  evaluateRetrievalThreshold,
  getScoreDistribution,
  type LabelledRetrievalCase,
} from '../src/lib/ai/retrieval-evaluation-core'
import type { KnowledgeCategory } from '../src/lib/ai/types'

interface EvaluationCase {
  id: string
  query: string
  language: string
  category: string | null
  expectedDocumentIdentifiers: string[]
  expectedSections: string[]
  requiresApprovedDocument: boolean
  irrelevant: boolean
  split?: 'calibration' | 'holdout'
}

function parseLimit(args: string[]): number | null {
  const index = args.indexOf('--limit')
  if (index < 0) return null
  const value = Number(args[index + 1])
  if (!Number.isInteger(value) || value < 1 || value > 30) {
    throw new Error('--limit must be an integer from 1 through 30.')
  }
  if (args.length !== 2) throw new Error('Use only --limit with a numeric value.')
  return value
}

function isRelevant(
  passage: Awaited<ReturnType<typeof retrieveKnowledge>>['passages'][number],
  item: EvaluationCase,
): boolean {
  return item.expectedDocumentIdentifiers.includes(passage.document_identifier)
    && (item.expectedSections.length === 0
      || (passage.section_heading !== null && item.expectedSections.includes(passage.section_heading)))
}

function average(values: Array<number | null>) {
  const measured = values.filter((value): value is number => value !== null)
  return measured.length
    ? measured.reduce((total, value) => total + value, 0) / measured.length
    : null
}

async function main() {
  loadEnvConfig(process.cwd())
  if (process.env.RAG_MIGRATION_018_APPROVED !== 'true'
    || process.env.RAG_ALLOW_HOSTED_RETRIEVAL !== 'true') {
    throw new Error(
      'Hosted retrieval evaluation is disabled. Set both RAG_MIGRATION_018_APPROVED=true and RAG_ALLOW_HOSTED_RETRIEVAL=true only after owner approval and migration deployment.',
    )
  }

  const limit = parseLimit(process.argv.slice(2))
  const [evaluationText, manifestText] = await Promise.all([
    readFile(resolve(process.cwd(), 'knowledge-base', 'retrieval-evaluation.json'), 'utf8'),
    readFile(resolve(process.cwd(), 'knowledge-base', 'manifest.json'), 'utf8'),
  ])
  const evaluation = JSON.parse(evaluationText) as {
    cases: EvaluationCase[]
  }
  const manifest = validateKnowledgeManifest(JSON.parse(manifestText))
  const approvedSources = getApprovedSources(manifest)
  const sourceByIdentifier = new Map(approvedSources.map((source) => [source.identifier, source]))
  const configuredThreshold = getRagConfiguration().minimumSimilarity
  const cases = limit ? evaluation.cases.slice(0, limit) : evaluation.cases
  const outcomes = []
  const labelledCases: LabelledRetrievalCase[] = []
  for (const item of cases) {
    if (item.category !== null && !knowledgeCategories.includes(item.category as KnowledgeCategory)) {
      throw new Error(`Unknown evaluation category in case ${item.id}.`)
    }
    const result = await retrieveKnowledge(item.query, {
      category: item.category === null ? undefined : item.category as KnowledgeCategory,
      topK: 20,
      minSimilarity: -1,
      maxContextCharacters: 20000,
    })
    const expected = new Set(item.expectedDocumentIdentifiers)
    const thresholdMatches = result.passages.filter((passage) => passage.similarity >= configuredThreshold)
    const topFive = thresholdMatches.slice(0, 5)
    const relevant = topFive.filter((passage) => isRelevant(passage, item))
    const retrievedExpected = new Set(relevant.map((passage) => passage.document_identifier))
    const corpusCovered = item.expectedDocumentIdentifiers.some((identifier) => sourceByIdentifier.has(identifier))
    const recall = corpusCovered && expected.size > 0 ? retrievedExpected.size / expected.size : null
    const citationCandidates = thresholdMatches.slice(0, 5).map((passage) => passage.citation)
    const citationMetadataChecks = citationCandidates.map((citation) => {
      const source = sourceByIdentifier.get(citation.documentIdentifier)
      return source !== undefined
        && citation.title === source.title
        && citation.sourceOrganization === source.sourceOrganization
        && citation.sourceUrl === source.sourceUrl
        && citation.documentIdentifier === source.identifier
    })
    const citationRelevanceChecks = citationCandidates.map((citation) => (
      expected.has(citation.documentIdentifier)
      && (item.expectedSections.length === 0
        || (citation.sectionHeading !== null && item.expectedSections.includes(citation.sectionHeading)))
    ))
    const matches = result.passages.map((passage) => ({
      document_identifier: passage.document_identifier,
      section_heading: passage.section_heading,
      similarity: passage.similarity,
    }))
    labelledCases.push({
      id: item.id,
      expectedDocumentIdentifiers: item.expectedDocumentIdentifiers,
      expectedSections: item.expectedSections,
      irrelevant: item.irrelevant,
      corpusCovered,
      matches,
    })
    outcomes.push({
      id: item.id,
      language: item.language,
      split: item.split ?? 'calibration',
      corpusCoverage: corpusCovered ? 'covered' : 'gap',
      precisionAt5: corpusCovered && !item.irrelevant ? relevant.length / 5 : null,
      recallAt5: recall,
      citationMetadataValidity: citationMetadataChecks.length > 0
        ? citationMetadataChecks.filter(Boolean).length / citationMetadataChecks.length
        : null,
      citationRelevance: citationRelevanceChecks.length > 0
        ? citationRelevanceChecks.filter(Boolean).length / citationRelevanceChecks.length
        : null,
      answerSupport: 'not_measured_retrieval_only',
      irrelevantRejected: item.irrelevant
        ? !thresholdMatches.some((passage) => passage.similarity >= configuredThreshold)
        : null,
      relevantPassages: relevant.length,
      hasRelevantResults: thresholdMatches.length > 0,
      similarityScores: result.passages.map((passage) => passage.similarity),
      relevantSimilarityScores: relevant.map((passage) => passage.similarity),
      requiresApprovedDocument: item.requiresApprovedDocument,
    })
    console.log(JSON.stringify(outcomes[outcomes.length - 1]))
  }

  const coveredOutcomes = outcomes.filter((outcome) => outcome.corpusCoverage === 'covered'
    && outcome.irrelevantRejected === null)
  const caseById = new Map(cases.map((item) => [item.id, item]))
  const agriculturalOutcomes = outcomes.filter((outcome) => {
    const item = caseById.get(outcome.id)
    return Boolean(item && !item.irrelevant && item.category !== null
      && item.category !== 'agribridge_platform_workflows')
  })
  const irrelevantOutcomes = outcomes.filter((outcome) => outcome.irrelevantRejected !== null)
  const calibrationCases = labelledCases.filter((item) => (
    cases.find((evaluationCase) => evaluationCase.id === item.id)?.split !== 'holdout'
  ))
  const holdoutCases = labelledCases.filter((item) => (
    cases.find((evaluationCase) => evaluationCase.id === item.id)?.split === 'holdout'
  ))
  const calibratedThreshold = calibrateMinimumSimilarity(calibrationCases)
  const holdoutEvaluation = calibratedThreshold && holdoutCases.length
    ? evaluateRetrievalThreshold(holdoutCases, calibratedThreshold.threshold)
    : null
  const relevantScores = labelledCases.flatMap((item) => item.matches
    .filter((match) => item.corpusCovered && !item.irrelevant
      && item.expectedDocumentIdentifiers.includes(match.document_identifier)
      && (item.expectedSections.length === 0
        || (match.section_heading !== null && item.expectedSections.includes(match.section_heading))))
    .map((match) => match.similarity))
  const irrelevantScores = labelledCases.filter((item) => item.irrelevant)
    .flatMap((item) => item.matches.map((match) => match.similarity))

  console.log(JSON.stringify({
    summary: {
      casesRun: outcomes.length,
      corpusCoverage: {
        agriculturalCases: agriculturalOutcomes.length,
        coveredAgriculturalCases: agriculturalOutcomes.filter((outcome) => outcome.corpusCoverage === 'covered').length,
        agriculturalCoverageRate: agriculturalOutcomes.length
          ? agriculturalOutcomes.filter((outcome) => outcome.corpusCoverage === 'covered').length / agriculturalOutcomes.length
          : null,
      },
      coveredQueryRetrieval: {
        cases: coveredOutcomes.length,
        precisionAt5: average(coveredOutcomes.map((outcome) => outcome.precisionAt5)),
        recallAt5: average(coveredOutcomes.map((outcome) => outcome.recallAt5)),
        citationMetadataValidity: average(coveredOutcomes.map((outcome) => outcome.citationMetadataValidity)),
        citationRelevance: average(coveredOutcomes.map((outcome) => outcome.citationRelevance)),
        answerSupport: 'requires separate answer-generation review',
      },
      irrelevantRejectionRate: average(irrelevantOutcomes.map((outcome) => outcome.irrelevantRejected ? 1 : 0)),
      relevantSimilarityDistribution: getScoreDistribution(relevantScores),
      irrelevantSimilarityDistribution: getScoreDistribution(irrelevantScores),
      thresholdCalibration: calibratedThreshold,
      configuredThreshold,
      configuredThresholdMetrics: evaluateRetrievalThreshold(labelledCases, configuredThreshold),
      holdoutAtCalibratedThreshold: holdoutEvaluation,
      englishCases: outcomes.filter((outcome) => outcome.language === 'en').length,
      hindiCases: outcomes.filter((outcome) => outcome.language === 'hi').length,
      evaluationSplits: {
        calibration: calibrationCases.length,
        holdout: holdoutCases.length,
      },
      hostedDatabaseUsed: true,
    },
  }))
}

main().catch((error: unknown) => {
  console.error(`Retrieval evaluation failed: ${error instanceof Error ? error.message : 'Unexpected failure.'}`)
  process.exitCode = 1
})
