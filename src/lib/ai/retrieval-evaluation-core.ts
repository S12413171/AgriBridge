export interface LabelledRetrievalCase {
  id: string
  expectedDocumentIdentifiers: readonly string[]
  expectedSections: readonly string[]
  irrelevant: boolean
  corpusCovered: boolean
  matches: readonly {
    document_identifier: string
    section_heading: string | null
    similarity: number
  }[]
}

export interface ThresholdEvaluation {
  threshold: number
  coveredQueryCount: number
  irrelevantQueryCount: number
  precisionAt5: number | null
  recallAt5: number | null
  supportedQueryAcceptanceRate: number | null
  irrelevantRejectionRate: number | null
  balancedAccuracy: number | null
}

function isRelevant(
  match: LabelledRetrievalCase['matches'][number],
  item: LabelledRetrievalCase,
): boolean {
  return item.expectedDocumentIdentifiers.includes(match.document_identifier)
    && (item.expectedSections.length === 0
      || (match.section_heading !== null && item.expectedSections.includes(match.section_heading)))
}

function average(values: number[]): number | null {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null
}

export function evaluateRetrievalThreshold(
  cases: readonly LabelledRetrievalCase[],
  threshold: number,
): ThresholdEvaluation {
  if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
    throw new Error('Evaluation threshold must be a finite value from -1 through 1.')
  }
  const coveredCases = cases.filter((item) => item.corpusCovered && !item.irrelevant)
  const irrelevantCases = cases.filter((item) => item.irrelevant)
  const precisions: number[] = []
  const recalls: number[] = []
  const acceptedQueries: number[] = []
  const rejections: number[] = []

  for (const item of coveredCases) {
    const ranked = item.matches
      .filter((match) => Number.isFinite(match.similarity) && match.similarity >= threshold)
      .slice()
      .sort((left, right) => right.similarity - left.similarity)
      .slice(0, 5)
    const relevant = ranked.filter((match) => isRelevant(match, item))
    const expectedDocuments = new Set(item.expectedDocumentIdentifiers)
    const retrievedDocuments = new Set(relevant.map((match) => match.document_identifier))
    precisions.push(relevant.length / 5)
    recalls.push(expectedDocuments.size ? retrievedDocuments.size / expectedDocuments.size : 0)
    acceptedQueries.push(relevant.length > 0 ? 1 : 0)
  }

  for (const item of irrelevantCases) {
    const returned = item.matches.some(
      (match) => Number.isFinite(match.similarity) && match.similarity >= threshold,
    )
    rejections.push(returned ? 0 : 1)
  }

  const precisionAt5 = average(precisions)
  const recallAt5 = average(recalls)
  const supportedQueryAcceptanceRate = average(acceptedQueries)
  const irrelevantRejectionRate = average(rejections)
  const balancedAccuracy = supportedQueryAcceptanceRate === null || irrelevantRejectionRate === null
    ? null
    : (supportedQueryAcceptanceRate + irrelevantRejectionRate) / 2
  return {
    threshold,
    coveredQueryCount: coveredCases.length,
    irrelevantQueryCount: irrelevantCases.length,
    precisionAt5,
    recallAt5,
    supportedQueryAcceptanceRate,
    irrelevantRejectionRate,
    balancedAccuracy,
  }
}

export function calibrateMinimumSimilarity(
  cases: readonly LabelledRetrievalCase[],
): ThresholdEvaluation | null {
  const eligible = cases.filter((item) => item.corpusCovered || item.irrelevant)
  if (!eligible.some((item) => item.corpusCovered && !item.irrelevant)
    || !eligible.some((item) => item.irrelevant)) return null

  const observedScores = eligible.flatMap((item) => item.matches
    .map((match) => match.similarity)
    .filter((score) => Number.isFinite(score) && score >= -1 && score <= 1))
  const sortedScores = [...new Set(observedScores)].sort((a, b) => a - b)
  const midpoints = sortedScores.slice(1).map((score, index) => (
    (sortedScores[index] + score) / 2
  ))
  const thresholds = [...new Set([-1, ...sortedScores, ...midpoints, 1])].sort((a, b) => a - b)
  return thresholds
    .map((threshold) => evaluateRetrievalThreshold(eligible, threshold))
    .sort((left, right) => (
      (right.balancedAccuracy ?? -1) - (left.balancedAccuracy ?? -1)
      || (right.irrelevantRejectionRate ?? -1) - (left.irrelevantRejectionRate ?? -1)
      || (right.recallAt5 ?? -1) - (left.recallAt5 ?? -1)
      || left.threshold - right.threshold
    ))[0] ?? null
}

export function getScoreDistribution(scores: readonly number[]) {
  const sorted = scores.filter(Number.isFinite).slice().sort((left, right) => left - right)
  if (!sorted.length) return null
  const percentile = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]
  return {
    count: sorted.length,
    minimum: sorted[0],
    p25: percentile(0.25),
    median: percentile(0.5),
    p75: percentile(0.75),
    maximum: sorted[sorted.length - 1],
  }
}
