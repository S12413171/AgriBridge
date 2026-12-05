import {
  Contract,
  getAddress,
  type Provider,
  type Signer,
  type TransactionReceipt,
} from "ethers";
import {
  createDeterministicEventId,
  deriveOpaqueReference,
  hashEvidence,
  verifyEvidenceHash,
  type TraceabilityEventType,
  type VersionedEvidence,
} from "./evidence.js";

export interface ClaimedTraceabilityEvent {
  id: string;
  event_type: TraceabilityEventType;
  subject_ref: string;
  related_event_id: string | null;
  evidence_schema_version: number;
  evidence_payload: unknown;
  evidence_hash: string;
  status: "pending" | "submitted" | "confirmed";
  transaction_hash: string | null;
  chain_id: string | null;
  contract_address: string | null;
  confirmation_block_number: number | null;
  confirmation_block_hash: string | null;
  lease_id: string;
}

export interface TraceabilityEventDescriptor {
  id: string;
  event_type: TraceabilityEventType;
  evidence_schema_version: number;
}

export interface TraceabilityOutboxRepository {
  getDescriptor(id: string): Promise<TraceabilityEventDescriptor | null>;
  acquireSignerLease(address: string, leaseSeconds: number): Promise<string | null>;
  releaseSignerLease(address: string, leaseId: string): Promise<void>;
  markSubmitted(
    eventId: string,
    leaseId: string,
    transactionHash: string,
    chainId: string,
    contractAddress: string,
  ): Promise<void>;
  markConfirmed(
    eventId: string,
    leaseId: string,
    transactionHash: string,
    chainId: string,
    contractAddress: string,
    blockNumber: number,
    blockHash: string,
  ): Promise<void>;
  fail(
    eventId: string,
    leaseId: string,
    errorCode: TraceabilityErrorCode,
    retryable: boolean,
  ): Promise<void>;
  markReorged(
    eventId: string,
    leaseId: string,
    confirmationBlockNumber: number,
    observedBlockHash: string | null,
  ): Promise<void>;
}

export const TRACEABILITY_ERROR_CODES = [
  "CONFIG_INVALID",
  "RPC_UNAVAILABLE",
  "SIGNER_LOCK_BUSY",
  "TX_SUBMISSION_UNKNOWN",
  "TX_REVERTED",
  "RECEIPT_MISMATCH",
  "EVIDENCE_HASH_MISMATCH",
  "INTEGRITY_CONFLICT",
  "WORKER_INTERNAL",
  "PARENT_EVENT_PENDING",
  "CONFIRMATION_PENDING",
] as const;

export type TraceabilityErrorCode = (typeof TRACEABILITY_ERROR_CODES)[number];

export type ProcessingOutcome =
  | "submitted"
  | "confirmed"
  | "retry_scheduled"
  | "failed"
  | "integrity_conflict"
  | "reorged";

const eventTypeNumbers: Record<TraceabilityEventType, number> = {
  product_quality_evidence: 0,
  order_created: 1,
  supplier_allocation: 2,
  consignment_verified: 3,
  verification_rejected: 4,
  verification_resolution: 5,
  dispatch_confirmed: 6,
  delivery_confirmed: 7,
};

const zeroBytes32 = `0x${"0".repeat(64)}`;
const rpcReadRetryDelaysMs = [150, 300] as const;

function isTemporaryRpcFailure(error: unknown): boolean {
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== "object" || current === null || visited.has(current)) continue;
    visited.add(current);
    const record = current as Record<string, unknown>;
    const code = typeof record.code === "string"
      ? record.code.toUpperCase()
      : typeof record.code === "number"
        ? String(record.code)
        : "";
    const status = typeof record.status === "number"
      ? record.status
      : typeof record.statusCode === "number"
        ? record.statusCode
        : null;
    if (["NETWORK_ERROR", "TIMEOUT", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN",
      "ECONNREFUSED", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "-32005"].includes(code)) {
      return true;
    }
    if (status !== null) return status === 408 || status === 425 || status === 429 || status >= 500;
    const message = typeof record.message === "string" ? record.message.toLowerCase() : "";
    if (/timed?\s*out|timeout|temporarily unavailable|rate limit|too many requests|bad gateway|service unavailable|gateway timeout|connection reset|socket hang up|fetch failed/.test(message)) {
      return true;
    }
    for (const nested of [record.cause, record.error, record.info]) {
      if (typeof nested === "object" && nested !== null) pending.push(nested);
    }
  }
  return false;
}

export async function withBoundedRpcReadRetries<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const delayMs = rpcReadRetryDelaysMs[attempt];
      if (delayMs === undefined || !isTemporaryRpcFailure(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

function isVersionedEvidence(value: unknown): value is VersionedEvidence {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && Number.isSafeInteger((value as { schema_version?: unknown }).schema_version)
    && (value as { schema_version: number }).schema_version > 0;
}

function isMatchingAnchor(
  values: readonly unknown[],
  eventId: string,
  eventType: TraceabilityEventType,
  subjectRef: string,
  relatedEventId: string,
  evidenceHash: string,
): boolean {
  let actualEventType: bigint;
  try {
    actualEventType = BigInt(String(values[1]));
  } catch {
    return false;
  }
  return String(values[0]).toLowerCase() === eventId.toLowerCase()
    && actualEventType === BigInt(eventTypeNumbers[eventType])
    && String(values[2]).toLowerCase() === subjectRef.toLowerCase()
    && String(values[3]).toLowerCase() === relatedEventId.toLowerCase()
    && String(values[4]).toLowerCase() === evidenceHash.toLowerCase();
}

function throwIntegrityConflict(): never {
  throw new TraceabilityWorkerError("INTEGRITY_CONFLICT", false);
}

export class TraceabilityWorkerError extends Error {
  constructor(
    readonly code: TraceabilityErrorCode,
    readonly retryable: boolean,
  ) {
    super(code);
  }
}

export interface ProcessTraceabilityEventOptions {
  contract: Contract;
  contractAddress: string;
  provider: Provider;
  signer: Signer;
  repository: TraceabilityOutboxRepository;
  referenceHmacKey: Uint8Array;
  chainId: bigint;
  confirmations: number;
  deploymentBlock: number;
}

export async function processClaimedTraceabilityEvent(
  event: ClaimedTraceabilityEvent,
  options: ProcessTraceabilityEventOptions,
): Promise<ProcessingOutcome> {
  let signerLease: string | null = null;
  let signerAddress: string | undefined;
  let retainSignerLease = false;
  try {
    signerAddress = getAddress(await options.signer.getAddress());
    const authorized = await withBoundedRpcReadRetries(() =>
      options.contract.getFunction("authorizedWriters")(signerAddress),
    ) as boolean;
    if (!authorized) {
      throw new TraceabilityWorkerError("CONFIG_INVALID", false);
    }
    if ((event.chain_id !== null && BigInt(event.chain_id) !== options.chainId)
      || (event.contract_address !== null
        && event.contract_address.toLowerCase() !== options.contractAddress.toLowerCase())) {
      throw new TraceabilityWorkerError("CONFIG_INVALID", false);
    }
    if (!isVersionedEvidence(event.evidence_payload)
      || event.evidence_payload.schema_version !== event.evidence_schema_version
      || !/^0x[0-9a-f]{64}$/i.test(`0x${event.evidence_hash}`)) {
      throw new TraceabilityWorkerError("EVIDENCE_HASH_MISMATCH", false);
    }

    const evidenceHash = hashEvidence(event.evidence_payload);
    if (!verifyEvidenceHash(event.evidence_payload, `0x${event.evidence_hash}`)) {
      throw new TraceabilityWorkerError("EVIDENCE_HASH_MISMATCH", false);
    }

    const eventId = createDeterministicEventId(
      event.event_type,
      event.id,
      event.evidence_schema_version,
    );
    const subjectRef = deriveOpaqueReference(event.subject_ref, options.referenceHmacKey);
    let relatedEventId = zeroBytes32;
    if (event.related_event_id) {
      const parent = await options.repository.getDescriptor(event.related_event_id);
      if (!parent) throwIntegrityConflict();
      relatedEventId = createDeterministicEventId(
        parent.event_type,
        parent.id,
        parent.evidence_schema_version,
      );
      const parentAnchored = await withBoundedRpcReadRetries(() =>
        options.contract.getFunction("hasEvent")(relatedEventId),
      ) as boolean;
      if (!parentAnchored) {
        throw new TraceabilityWorkerError("PARENT_EVENT_PENDING", true);
      }
    }

    const existing = await withBoundedRpcReadRetries(() =>
      options.contract.getFunction("hasEvent")(eventId),
    ) as boolean;
    if (existing) {
      const outcome = await reconcileExistingEvent(
        event,
        options,
        eventId,
        subjectRef,
        relatedEventId,
        evidenceHash,
      );
      if (outcome === "confirmed") return outcome;
      return outcome;
    }

    if (event.status === "confirmed") {
      if (event.confirmation_block_number === null || !event.confirmation_block_hash) {
        throwIntegrityConflict();
      }
      const observedBlock = await withBoundedRpcReadRetries(() =>
        options.provider.getBlock(event.confirmation_block_number!),
      );
      const observedBlockHash = observedBlock?.hash ?? null;
      if (observedBlockHash === event.confirmation_block_hash) {
        throwIntegrityConflict();
      }
      await options.repository.markReorged(
        event.id,
        event.lease_id,
        event.confirmation_block_number,
        observedBlockHash,
      );
      return "reorged";
    }

    if (event.transaction_hash) {
      const recordedReceipt = await withBoundedRpcReadRetries(() =>
        options.provider.getTransactionReceipt(event.transaction_hash!),
      );
      if (!recordedReceipt) {
        await options.repository.markSubmitted(
          event.id,
          event.lease_id,
          event.transaction_hash,
          options.chainId.toString(),
          options.contractAddress,
        );
        return "submitted";
      }
      if (recordedReceipt.status === 0) {
        throw new TraceabilityWorkerError("TX_REVERTED", false);
      }
      throw new TraceabilityWorkerError("RECEIPT_MISMATCH", false);
    }

    signerLease = await options.repository.acquireSignerLease(signerAddress, 600);
    if (!signerLease) {
      throw new TraceabilityWorkerError("SIGNER_LOCK_BUSY", true);
    }

    let transaction;
    try {
      transaction = await options.contract.getFunction("anchorEvent")(
        eventId,
        eventTypeNumbers[event.event_type],
        subjectRef,
        relatedEventId,
        evidenceHash,
      );
    } catch {
      retainSignerLease = true;
      throw new TraceabilityWorkerError("TX_SUBMISSION_UNKNOWN", true);
    }
    retainSignerLease = true;
    await options.repository.markSubmitted(
      event.id,
      event.lease_id,
      transaction.hash,
      options.chainId.toString(),
      options.contractAddress,
    );
    retainSignerLease = false;
    return "submitted";
  } catch (error) {
    const workerError = error instanceof TraceabilityWorkerError
      ? error
      : new TraceabilityWorkerError("RPC_UNAVAILABLE", true);
    if (retainSignerLease) {
      console.warn("Traceability signer lease retained while submission outcome is uncertain.", {
        eventId: event.id,
        errorCode: workerError.code,
      });
    }
    await options.repository.fail(
      event.id,
      event.lease_id,
      workerError.code,
      workerError.retryable,
    );
    return workerError.code === "INTEGRITY_CONFLICT"
      ? "integrity_conflict"
      : workerError.retryable
        ? "retry_scheduled"
        : "failed";
  } finally {
    if (signerLease && signerAddress && !retainSignerLease) {
      try {
        await options.repository.releaseSignerLease(
          signerAddress,
          signerLease,
        );
      } catch {
        console.error("Traceability signer lease release failed.", {
          eventId: event.id,
          errorCode: "WORKER_INTERNAL",
        });
      }
    }
  }
}

async function reconcileExistingEvent(
  event: ClaimedTraceabilityEvent,
  options: ProcessTraceabilityEventOptions,
  eventId: string,
  subjectRef: string,
  relatedEventId: string,
  evidenceHash: string,
): Promise<ProcessingOutcome> {
  const record = await withBoundedRpcReadRetries(() =>
    options.contract.getFunction("getTraceEvent")(eventId),
  );
  const recordValues = Array.from(record as Iterable<unknown>);
  if (!isMatchingAnchor(
    [eventId, ...recordValues],
    eventId,
    event.event_type,
    subjectRef,
    relatedEventId,
    evidenceHash,
  )) {
    throwIntegrityConflict();
  }

  const matchingLogs = await withBoundedRpcReadRetries(() => options.provider.getLogs({
    address: options.contractAddress,
    topics: options.contract.interface.encodeFilterTopics("TraceEventAnchored", [eventId]),
    fromBlock: options.deploymentBlock,
  }));
  if (matchingLogs.length !== 1) {
    throw new TraceabilityWorkerError("RECEIPT_MISMATCH", true);
  }

  const log = matchingLogs[0];
  const parsed = options.contract.interface.parseLog(log);
  if (!parsed || parsed.name !== "TraceEventAnchored"
    || !isMatchingAnchor(
      Array.from(parsed.args),
      eventId,
      event.event_type,
      subjectRef,
      relatedEventId,
      evidenceHash,
    )) {
    throwIntegrityConflict();
  }

  const transactionHash = log.transactionHash;
  if (event.transaction_hash
    && event.transaction_hash.toLowerCase() !== log.transactionHash.toLowerCase()) {
    const recordedReceipt = await withBoundedRpcReadRetries(() =>
      options.provider.getTransactionReceipt(event.transaction_hash!),
    );
    if (recordedReceipt?.status === 1) throwIntegrityConflict();
  }
  const receipt: TransactionReceipt | null = await withBoundedRpcReadRetries(() =>
    options.provider.getTransactionReceipt(transactionHash),
  );
  if (!receipt) {
    throw new TraceabilityWorkerError("RPC_UNAVAILABLE", true);
  }
  if (receipt.status !== 1 || receipt.blockHash !== log.blockHash
    || receipt.blockNumber !== log.blockNumber) {
    throwIntegrityConflict();
  }
  if ((!event.transaction_hash
    || event.transaction_hash.toLowerCase() !== transactionHash.toLowerCase())
    && event.status !== "confirmed") {
    await options.repository.markSubmitted(
      event.id,
      event.lease_id,
      transactionHash,
      options.chainId.toString(),
      options.contractAddress,
    );
    return "submitted";
  }

  const latestBlock = await withBoundedRpcReadRetries(() => options.provider.getBlockNumber());
  if (latestBlock - receipt.blockNumber + 1 < options.confirmations) {
    if (event.status === "confirmed") {
      await options.repository.fail(
        event.id,
        event.lease_id,
        "CONFIRMATION_PENDING",
        true,
      );
      return "retry_scheduled";
    }
    await options.repository.markSubmitted(event.id, event.lease_id, transactionHash,
      options.chainId.toString(), options.contractAddress);
    return "submitted";
  }
  const confirmationBlock = await withBoundedRpcReadRetries(() =>
    options.provider.getBlock(receipt.blockNumber),
  );
  if (!confirmationBlock || confirmationBlock.hash !== receipt.blockHash) {
    throw new TraceabilityWorkerError("RPC_UNAVAILABLE", true);
  }
  await options.repository.markConfirmed(
    event.id,
    event.lease_id,
    transactionHash,
    options.chainId.toString(),
    options.contractAddress,
    receipt.blockNumber,
    receipt.blockHash,
  );
  return "confirmed";
}
