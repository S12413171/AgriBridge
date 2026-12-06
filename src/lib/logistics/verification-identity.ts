import { matchesExpectedCommodity } from '@/lib/quality/identity'
import type { ProductIdentityOutcome } from '@/types/quality'

export interface VerificationIdentityInput {
  expectedCommodity: string
  observedCommodity: string
  outcome: ProductIdentityOutcome | null
  assessmentVerified: boolean
  manualConfirmation: boolean
  requiresManualReview: boolean
}

export type VerificationIdentityDecision =
  | { allowed: true; identityMatches: true }
  | { allowed: false; identityMatches: false; reason: string }

export function evaluateApprovedProductIdentity(
  input: VerificationIdentityInput,
): VerificationIdentityDecision {
  if (!input.assessmentVerified || input.outcome === null) {
    return {
      allowed: false,
      identityMatches: false,
      reason: 'A current server-verified identity assessment is required before approval.',
    }
  }
  if (input.outcome === 'mismatched') {
    return {
      allowed: false,
      identityMatches: false,
      reason: 'The inspection image contains a reliable product mismatch; reject it for resolution.',
    }
  }
  if (!matchesExpectedCommodity(input.observedCommodity, input.expectedCommodity)) {
    return {
      allowed: false,
      identityMatches: false,
      reason: 'The physically observed commodity does not match the ordered product.',
    }
  }
  if ((input.outcome !== 'matched' || input.requiresManualReview) && !input.manualConfirmation) {
    return {
      allowed: false,
      identityMatches: false,
      reason: 'This uncertain, unsupported, or conflicting assessment requires an authorized administrator to confirm manual inspection.',
    }
  }
  return { allowed: true, identityMatches: true }
}
