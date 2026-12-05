export type TraceabilityEventStatus =
  | 'pending'
  | 'processing'
  | 'submitted'
  | 'confirmed'
  | 'failed'
  | 'integrity_conflict'
  | string

export type TraceabilityEvent = {
  id: string
  event_type: string
  evidence_schema_version: number | null
  evidence_hash: string | null
  status: TraceabilityEventStatus
  created_at: string
  submitted_at: string | null
  confirmed_at: string | null
  chain_id: number | string | null
  contract_address: string | null
  transaction_hash: string | null
  confirmation_block_number: number | string | null
  confirmation_block_hash: string | null
  last_error_code: string | null
}

export type TraceabilityCursor = {
  created_at: string
  id: string
} | null

export type TraceabilityResponse = {
  events: TraceabilityEvent[]
  next_cursor: TraceabilityCursor
}

export const TRACEABILITY_EVENT_TYPES = [
  'product_quality_evidence',
  'order_created',
  'supplier_allocation',
  'consignment_verified',
  'verification_rejected',
  'verification_resolution',
  'dispatch_confirmed',
  'delivery_confirmed',
] as const

export function traceabilityEventLabel(eventType: string): string {
  const labels: Record<string, string> = {
    product_quality_evidence: 'Produce quality evidence',
    order_created: 'Order created',
    supplier_allocation: 'Supplier allocation',
    consignment_verified: 'Consignment verification',
    verification_rejected: 'Consignment rejected',
    verification_resolution: 'Verification resolution',
    dispatch_confirmed: 'Dispatch confirmed',
    delivery_confirmed: 'Delivery confirmed',
  }
  return labels[eventType] || eventType.replace(/_/g, ' ')
}

export function traceabilityStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: 'Awaiting blockchain anchoring',
    processing: 'Preparing blockchain transaction',
    submitted: 'Transaction submitted',
    confirmed: 'Confirmed on blockchain',
    failed: 'Temporary blockchain processing issue',
    integrity_conflict: 'Integrity conflict',
  }
  return labels[status] || status.replace(/_/g, ' ')
}

export function isValidSepoliaChainId(chainId: number | string | null): boolean {
  const numeric = Number(chainId)
  return Number.isFinite(numeric) && numeric === 11155111
}

export function isValidTransactionHash(hash: unknown): hash is string {
  return typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash)
}

export function getSepoliaExplorerUrl(
  transactionHash: unknown,
  chainId: number | string | null,
): string | null {
  if (!isValidSepoliaChainId(chainId) || !isValidTransactionHash(transactionHash)) {
    return null
  }
  return `https://sepolia.etherscan.io/tx/${transactionHash}`
}

export function sortBusinessChronology(events: TraceabilityEvent[]): TraceabilityEvent[] {
  return [...events].sort((left, right) => {
    const leftTime = Date.parse(left.created_at)
    const rightTime = Date.parse(right.created_at)
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return leftTime - rightTime
    }
    return left.id.localeCompare(right.id)
  })
}

export function isSafeProcessingError(errorCode: unknown): errorCode is string {
  return typeof errorCode === 'string'
    && /^[A-Z0-9][A-Z0-9_:-]{0,63}$/.test(errorCode)
}
