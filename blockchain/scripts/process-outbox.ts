import {
  Contract,
  FetchRequest,
  getAddress,
  JsonRpcProvider,
  Wallet,
} from "ethers";
import {
  processClaimedTraceabilityEvent,
  type ClaimedTraceabilityEvent,
  type TraceabilityEventDescriptor,
  type TraceabilityErrorCode,
  type TraceabilityOutboxRepository,
  withBoundedRpcReadRetries,
} from "../src/outbox-worker.js";
import { validateTraceabilityContract } from "../src/chain.js";
import type { TraceabilityEventType } from "../src/evidence.js";

const traceabilityAbi = [
  "function authorizedWriters(address writer) view returns (bool)",
  "function hasEvent(bytes32 eventId) view returns (bool)",
  "function getTraceEvent(bytes32 eventId) view returns (uint8 eventType, bytes32 subjectId, bytes32 relatedEventId, bytes32 evidenceHash, uint64 anchoredAt, address writer)",
  "function anchorEvent(bytes32 eventId, uint8 eventType, bytes32 subjectId, bytes32 relatedEventId, bytes32 evidenceHash)",
  "event TraceEventAnchored(bytes32 indexed eventId, uint8 eventType, bytes32 indexed subjectId, bytes32 relatedEventId, bytes32 evidenceHash, uint64 anchoredAt, address indexed writer)",
];
const allowedEventTypes = new Set<TraceabilityEventType>([
  "product_quality_evidence",
  "order_created",
  "supplier_allocation",
  "consignment_verified",
  "verification_rejected",
  "verification_resolution",
  "dispatch_confirmed",
  "delivery_confirmed",
]);

class SafeRpcError extends Error {
  constructor(readonly rpcName: string) {
    super(rpcName);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("configuration");
  return value;
}

function integerEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("configuration");
  }
  return value;
}

function parseClaimedEvent(value: unknown): ClaimedTraceabilityEvent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const confirmationBlockNumber = row.confirmation_block_number === null
    ? null
    : typeof row.confirmation_block_number === "number"
      ? row.confirmation_block_number
      : typeof row.confirmation_block_number === "string"
        && /^\d+$/.test(row.confirmation_block_number)
        ? Number(row.confirmation_block_number)
        : Number.NaN;
  if (typeof row.id !== "string"
    || typeof row.event_type !== "string"
    || !allowedEventTypes.has(row.event_type as TraceabilityEventType)
    || !["pending", "submitted", "confirmed"].includes(String(row.status))
    || typeof row.subject_ref !== "string"
    || (row.related_event_id !== null && typeof row.related_event_id !== "string")
    || !Number.isSafeInteger(row.evidence_schema_version)
    || typeof row.evidence_hash !== "string"
    || typeof row.lease_id !== "string"
    || (row.transaction_hash !== null && typeof row.transaction_hash !== "string")
    || (row.chain_id !== null && typeof row.chain_id !== "string" && typeof row.chain_id !== "number")
    || (row.contract_address !== null && typeof row.contract_address !== "string")
    || (confirmationBlockNumber !== null
      && (!Number.isSafeInteger(confirmationBlockNumber) || confirmationBlockNumber < 0))
    || (row.confirmation_block_hash !== null && typeof row.confirmation_block_hash !== "string")) {
    return null;
  }
  return {
    id: row.id,
    event_type: row.event_type as TraceabilityEventType,
    subject_ref: row.subject_ref,
    related_event_id: row.related_event_id,
    evidence_schema_version: row.evidence_schema_version as number,
    evidence_payload: row.evidence_payload,
    evidence_hash: row.evidence_hash,
    status: row.status as ClaimedTraceabilityEvent["status"],
    transaction_hash: row.transaction_hash,
    chain_id: row.chain_id === null ? null : String(row.chain_id),
    contract_address: row.contract_address,
    confirmation_block_number: confirmationBlockNumber,
    confirmation_block_hash: row.confirmation_block_hash,
    lease_id: row.lease_id,
  };
}

function createRepository(supabaseUrl: string, serviceRoleKey: string): TraceabilityOutboxRepository & {
  claim(limit: number, leaseSeconds: number): Promise<ClaimedTraceabilityEvent[]>;
} {
  const baseUrl = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rpc/`;
  async function rpc(name: string, parameters: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${name}`, {
        method: "POST",
        headers: {
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(parameters),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SafeRpcError(name);
    }
    if (!response.ok) throw new SafeRpcError(name);
    try {
      return await response.json() as unknown;
    } catch {
      throw new SafeRpcError(name);
    }
  }

  async function booleanRpc(name: string, parameters: Record<string, unknown>): Promise<void> {
    const result = await rpc(name, parameters);
    if (result !== true) throw new SafeRpcError(name);
  }

  return {
    async claim(limit, leaseSeconds) {
      const result = await rpc("claim_blockchain_traceability_events", {
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
      });
      if (!Array.isArray(result)) throw new SafeRpcError("claim_blockchain_traceability_events");
      const events = result.map(parseClaimedEvent);
      if (events.some((event) => event === null)) {
        throw new SafeRpcError("claim_blockchain_traceability_events");
      }
      return events.filter((event): event is ClaimedTraceabilityEvent => event !== null);
    },
    async getDescriptor(id): Promise<TraceabilityEventDescriptor | null> {
      const result = await rpc("get_blockchain_traceability_event_descriptor", { p_event_id: id });
      const row = Array.isArray(result) ? result[0] : result;
      if (row === null || row === undefined) return null;
      if (typeof row !== "object" || typeof (row as Record<string, unknown>).id !== "string"
        || typeof (row as Record<string, unknown>).event_type !== "string"
        || !allowedEventTypes.has((row as Record<string, unknown>).event_type as TraceabilityEventType)
        || !Number.isSafeInteger((row as Record<string, unknown>).evidence_schema_version)) {
        throw new SafeRpcError("get_blockchain_traceability_event_descriptor");
      }
      const descriptor = row as Record<string, unknown>;
      return {
        id: descriptor.id as string,
        event_type: descriptor.event_type as TraceabilityEventType,
        evidence_schema_version: descriptor.evidence_schema_version as number,
      };
    },
    async acquireSignerLease(address, leaseSeconds) {
      const result = await rpc("acquire_blockchain_traceability_signer_lease", {
        p_signer_address: address,
        p_lease_seconds: leaseSeconds,
      });
      return typeof result === "string" ? result : null;
    },
    async releaseSignerLease(address, leaseId) {
      await booleanRpc("release_blockchain_traceability_signer_lease", {
        p_signer_address: address,
        p_lease_id: leaseId,
      });
    },
    async markSubmitted(eventId, leaseId, transactionHash, chainId, contractAddress) {
      await booleanRpc("mark_blockchain_traceability_submitted", {
        p_event_id: eventId,
        p_lease_id: leaseId,
        p_transaction_hash: transactionHash,
        p_chain_id: chainId,
        p_contract_address: contractAddress,
      });
    },
    async markConfirmed(
      eventId, leaseId, transactionHash, chainId, contractAddress, blockNumber, blockHash,
    ) {
      await booleanRpc("confirm_blockchain_traceability_event", {
        p_event_id: eventId,
        p_lease_id: leaseId,
        p_transaction_hash: transactionHash,
        p_chain_id: chainId,
        p_contract_address: contractAddress,
        p_block_number: blockNumber,
        p_block_hash: blockHash,
      });
    },
    async fail(eventId, leaseId, errorCode: TraceabilityErrorCode, retryable) {
      const result = await rpc("fail_blockchain_traceability_event", {
        p_event_id: eventId,
        p_lease_id: leaseId,
        p_error_code: errorCode,
        p_retryable: retryable,
      });
      if (typeof result !== "string") throw new SafeRpcError("fail_blockchain_traceability_event");
    },
    async markReorged(eventId, leaseId, confirmationBlockNumber, observedBlockHash) {
      await booleanRpc("mark_blockchain_traceability_reorged", {
        p_event_id: eventId,
        p_lease_id: leaseId,
        p_confirmation_block_number: confirmationBlockNumber,
        p_observed_block_hash: observedBlockHash,
      });
    },
  };
}

async function main(): Promise<void> {
  const networkProfile = process.env.TRACEABILITY_NETWORK_PROFILE?.trim() || "local";
  let rpcUrl: string;
  let supabaseUrl: string;
  let serviceRoleKey: string;
  let privateKey: string;
  let referenceKey: Uint8Array;
  let chainId: bigint;
  let contractAddress: string;
  let batchSize: number;
  let leaseSeconds: number;
  let confirmations: number;
  let deploymentBlock: number;
  let runTimeoutMs: number;
  try {
    rpcUrl = requiredEnv("TRACEABILITY_RPC_URL");
    supabaseUrl = requiredEnv("NEXT_PUBLIC_SUPABASE_URL");
    serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    privateKey = requiredEnv("TRACEABILITY_SIGNER_PRIVATE_KEY");
    const referenceKeyHex = requiredEnv("TRACEABILITY_REFERENCE_HMAC_KEY");
    const chainIdValue = requiredEnv("TRACEABILITY_CHAIN_ID");
    contractAddress = getAddress(requiredEnv("TRACEABILITY_CONTRACT_ADDRESS"));
    if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)
      || !/^[0-9a-fA-F]{64}$/.test(referenceKeyHex)
      || !/^\d+$/.test(chainIdValue)) {
      throw new Error("configuration");
    }
    const rpc = new URL(rpcUrl);
    const isLocal = networkProfile === "local";
    const isSepolia = networkProfile === "sepolia";
    if (!isLocal && !isSepolia) throw new Error("configuration");
    if (isLocal
      && (rpc.protocol !== "http:"
        || !["localhost", "127.0.0.1", "[::1]"].includes(rpc.hostname))) {
      throw new Error("configuration");
    }
    if (isSepolia
      && (rpc.protocol !== "https:"
        || rpc.username !== ""
        || rpc.password !== ""
        || rpc.search !== ""
        || rpc.hash !== "")) {
      throw new Error("configuration");
    }
    referenceKey = Buffer.from(referenceKeyHex, "hex");
    chainId = BigInt(chainIdValue);
    if ((isLocal && chainId !== 31337n)
      || (isSepolia && chainId !== 11155111n)) {
      throw new Error("configuration");
    }
    batchSize = integerEnv("TRACEABILITY_BATCH_SIZE", 10, 1, 50);
    leaseSeconds = integerEnv("TRACEABILITY_LEASE_SECONDS", 120, 15, 600);
    confirmations = integerEnv("TRACEABILITY_CONFIRMATIONS", 1, 1, 100);
    deploymentBlock = integerEnv("TRACEABILITY_DEPLOYMENT_BLOCK", 0, 0, Number.MAX_SAFE_INTEGER);
    runTimeoutMs = integerEnv("TRACEABILITY_RUN_TIMEOUT_MS", 60_000, 5_000, 300_000);
    if (isSepolia) {
      const hostedActivation = process.env.TRACEABILITY_TESTNET_HOSTED_ACTIVATION?.trim();
      if (hostedActivation !== "btcfpfmiyuwqkxltimin"
        || !/^https:\/\/btcfpfmiyuwqkxltimin\.supabase\.co\/?$/.test(supabaseUrl)
        || confirmations < 2) {
        throw new Error("configuration");
      }
    }
    if (leaseSeconds < Math.ceil(runTimeoutMs / 1000) + 30) {
      throw new Error("configuration");
    }
    if (referenceKey.byteLength < 32) throw new Error("configuration");
  } catch {
    console.error("Traceability worker configuration is invalid; no events were claimed.");
    process.exitCode = 1;
    return;
  }

  const request = new FetchRequest(rpcUrl);
  request.timeout = 10_000;
  const provider = new JsonRpcProvider(request, chainId, { batchMaxCount: 1 });
  try {
    const validatedAddress = await withBoundedRpcReadRetries(() =>
      validateTraceabilityContract(provider, chainId, contractAddress),
    );
    const signer = new Wallet(privateKey, provider);
    const contract = new Contract(validatedAddress, traceabilityAbi, signer);
    const signerAddress = await signer.getAddress();
    const authorized = await withBoundedRpcReadRetries(() =>
      contract.getFunction("authorizedWriters")(signerAddress),
    ) as boolean;
    if (!authorized) throw new Error("signer");
    const repository = createRepository(supabaseUrl, serviceRoleKey);
    const deadline = Date.now() + runTimeoutMs;
    const claimed = await repository.claim(batchSize, leaseSeconds);
    const outcomes: Record<string, number> = {};
    let processed = 0;

    for (const event of claimed) {
      if (Date.now() >= deadline) break;
      const outcome = await processClaimedTraceabilityEvent(event, {
        contract,
        contractAddress: validatedAddress,
        provider,
        signer,
        repository,
        referenceHmacKey: referenceKey,
        chainId,
        confirmations,
        deploymentBlock,
      });
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      processed += 1;
      if (outcome === "retry_scheduled") break;
    }

    console.log(JSON.stringify({
      claimed: claimed.length,
      processed,
      leased_for_recovery: claimed.length - processed,
      outcomes,
    }));
  } catch {
    console.error("Traceability worker stopped during RPC, signer, or database validation.");
    process.exitCode = 1;
  } finally {
    provider.destroy();
  }
}

void main();
