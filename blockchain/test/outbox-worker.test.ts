import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "mocha";
import { Contract, type Provider, type Signer } from "ethers";
import { network } from "hardhat";
import {
  processClaimedTraceabilityEvent,
  withBoundedRpcReadRetries,
  type ClaimedTraceabilityEvent,
  type TraceabilityEventDescriptor,
  type TraceabilityErrorCode,
  type TraceabilityOutboxRepository,
} from "../src/outbox-worker.js";
import {
  createDeterministicEventId,
  deriveOpaqueReference,
  hashEvidence,
  type TraceabilityEventType,
  type VersionedEvidence,
} from "../src/evidence.js";

class MemoryOutbox implements TraceabilityOutboxRepository {
  readonly errors: TraceabilityErrorCode[] = [];
  confirmed = false;
  reorged = false;
  transactionHash: string | null = null;
  signerLeaseAvailable = true;
  failNextSubmissionPersistence = false;
  failDescriptorLookup = false;
  private signerLeaseHeld = false;
  private signerLeaseId: string | null = null;
  private signerLeaseAddress: string | null = null;
  signerLeaseReleases = 0;
  private readonly parents = new Map<string, TraceabilityEventDescriptor>();

  addParent(parent: TraceabilityEventDescriptor): void {
    this.parents.set(parent.id, parent);
  }

  async getDescriptor(id: string): Promise<TraceabilityEventDescriptor | null> {
    if (this.failDescriptorLookup) throw new Error("database unavailable");
    return this.parents.get(id) ?? null;
  }

  async acquireSignerLease(address: string, leaseSeconds: number): Promise<string | null> {
    if (!address || leaseSeconds < 1 || !this.signerLeaseAvailable || this.signerLeaseHeld) return null;
    this.signerLeaseHeld = true;
    this.signerLeaseAddress = address.toLowerCase();
    this.signerLeaseId = randomUUID();
    return this.signerLeaseId;
  }

  async releaseSignerLease(address: string, leaseId: string): Promise<void> {
    if (this.signerLeaseAddress !== address.toLowerCase() || this.signerLeaseId !== leaseId) return;
    this.signerLeaseReleases += 1;
    this.signerLeaseHeld = false;
    this.signerLeaseId = null;
    this.signerLeaseAddress = null;
  }

  expireSignerLease(): void {
    this.signerLeaseHeld = false;
    this.signerLeaseId = null;
    this.signerLeaseAddress = null;
  }

  async markSubmitted(
    _eventId: string,
    _leaseId: string,
    transactionHash: string,
  ): Promise<void> {
    if (this.failNextSubmissionPersistence) {
      this.failNextSubmissionPersistence = false;
      throw new Error("database unavailable");
    }
    this.transactionHash = transactionHash;
  }

  async markConfirmed(): Promise<void> {
    this.confirmed = true;
  }

  async fail(
    _eventId: string,
    _leaseId: string,
    errorCode: TraceabilityErrorCode,
  ): Promise<void> {
    this.errors.push(errorCode);
  }

  async markReorged(): Promise<void> {
    this.reorged = true;
  }
}

function createEvent(
  eventType: TraceabilityEventType,
  relatedEventId: string | null = null,
): ClaimedTraceabilityEvent {
  const evidence: VersionedEvidence = {
    schema_version: 1,
    event_type: eventType,
    occurred_at: "2026-12-04T10:00:00.000000Z",
    salt: randomUUID(),
  };
  return {
    id: randomUUID(),
    event_type: eventType,
    subject_ref: randomUUID(),
    related_event_id: relatedEventId,
    evidence_schema_version: 1,
    evidence_payload: evidence,
    evidence_hash: hashEvidence(evidence).slice(2),
    status: "pending",
    transaction_hash: null,
    chain_id: null,
    contract_address: null,
    confirmation_block_number: null,
    confirmation_block_hash: null,
    lease_id: randomUUID(),
  };
}

describe("transactional outbox processor on local Hardhat", () => {
  async function deploy() {
    const { ethers } = await network.getOrCreate();
    const [signer, unauthorizedSigner] = await ethers.getSigners();
    const contract = await ethers.deployContract("AgriBridgeTraceability");
    await contract.waitForDeployment();
    return {
      signer,
      unauthorizedSigner,
      contract,
      provider: ethers.provider,
      address: await contract.getAddress(),
    };
  }

  it("submits, reconciles the receipt, and confirms only after the configured depth", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("order_created");
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 9),
      chainId: 31337n,
      confirmations: 2,
      deploymentBlock: 0,
    };

    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    assert.ok(repository.transactionHash);
    assert.equal(repository.signerLeaseReleases, 1);
    event.status = "submitted";
    event.transaction_hash = repository.transactionHash;
    event.lease_id = randomUUID();

    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    await provider.send("evm_mine", []);
    event.lease_id = randomUUID();
    assert.equal(await processClaimedTraceabilityEvent(event, options), "confirmed");
    assert.equal(repository.confirmed, true);
    assert.deepEqual(repository.errors, []);
  });

  it("recovers a broadcast transaction when persistence is interrupted", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    repository.failNextSubmissionPersistence = true;
    const event = createEvent("order_created");
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 3),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };

    assert.equal(await processClaimedTraceabilityEvent(event, options), "retry_scheduled");
    assert.equal(await contract.getFunction("eventCount")(), 1n);
    assert.equal(repository.signerLeaseReleases, 0);
    repository.expireSignerLease();
    event.lease_id = randomUUID();
    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    assert.ok(repository.transactionHash);
    event.status = "submitted";
    event.transaction_hash = repository.transactionHash;
    event.lease_id = randomUUID();
    assert.equal(await processClaimedTraceabilityEvent(event, options), "confirmed");
    assert.deepEqual(repository.errors, ["RPC_UNAVAILABLE"]);
  });

  it("keeps a submitted transaction awaiting a receipt without a failure", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("order_created");
    const transactionHash = `0x${"a".repeat(64)}`;
    event.status = "submitted";
    event.transaction_hash = transactionHash;
    event.chain_id = "31337";
    event.contract_address = address;
    const receiptPendingProvider = new Proxy(provider, {
      get(target, property) {
        if (property === "getTransactionReceipt") return async () => null;
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Provider;

    assert.equal(await processClaimedTraceabilityEvent(event, {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider: receiptPendingProvider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 7),
      chainId: 31337n,
      confirmations: 2,
      deploymentBlock: 0,
    }), "submitted");
    assert.equal(repository.transactionHash, transactionHash);
    assert.deepEqual(repository.errors, []);
  });

  it("recovers from a transient RPC read failure without resubmitting", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("order_created");
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 14),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };

    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    event.status = "submitted";
    event.transaction_hash = repository.transactionHash;
    event.lease_id = randomUUID();
    let logAttempts = 0;
    const transientProvider = new Proxy(provider, {
      get(target, property) {
        if (property === "getLogs") {
          return async (...args: Parameters<Provider["getLogs"]>) => {
            logAttempts += 1;
            if (logAttempts === 1) {
              throw Object.assign(new Error("RPC request timed out"), { code: "TIMEOUT" });
            }
            return target.getLogs(...args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Provider;

    assert.equal(await processClaimedTraceabilityEvent(event, {
      ...options,
      provider: transientProvider,
    }), "confirmed");
    assert.equal(logAttempts, 2);
    assert.equal(await contract.getFunction("eventCount")(), 1n);
    assert.deepEqual(repository.errors, []);
  });

  it("keeps confirmed status on a shallow recheck and marks a detected chain reorg", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("delivery_confirmed");
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 2),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };
    const snapshot = await provider.send("evm_snapshot", []);
    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    event.status = "submitted";
    event.transaction_hash = repository.transactionHash;
    event.lease_id = randomUUID();
    assert.equal(await processClaimedTraceabilityEvent(event, options), "confirmed");
    const receipt = await provider.getTransactionReceipt(event.transaction_hash!);
    assert.ok(receipt);
    event.status = "confirmed";
    event.confirmation_block_number = receipt.blockNumber;
    event.confirmation_block_hash = receipt.blockHash;

    const flakyProvider = new Proxy(provider, {
      get(target, property) {
        if (property === "getLogs") return async () => { throw new Error("temporary RPC failure"); };
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Provider;
    assert.equal(await processClaimedTraceabilityEvent(event, {
      ...options,
      provider: flakyProvider,
    }), "retry_scheduled");
    assert.equal(event.status, "confirmed");
    assert.ok(repository.errors.includes("RPC_UNAVAILABLE"));

    await provider.send("evm_revert", [snapshot]);
    event.lease_id = randomUUID();
    assert.equal(await processClaimedTraceabilityEvent(event, options), "reorged");
    assert.equal(repository.reorged, true);
  });

  it("flags an existing chain event whose evidence differs from the outbox snapshot", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("supplier_allocation");
    const eventId = createDeterministicEventId(event.event_type, event.id);
    const subjectRef = deriveOpaqueReference(event.subject_ref, Buffer.alloc(32, 8));
    const wrongHash = hashEvidence({ schema_version: 1, tampered: true });
    await contract.getFunction("anchorEvent")(
      eventId,
      2,
      subjectRef,
      `0x${"0".repeat(64)}`,
      wrongHash,
    );

    const outcome = await processClaimedTraceabilityEvent(event, {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 8),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    });
    assert.equal(outcome, "integrity_conflict");
    assert.deepEqual(repository.errors, ["INTEGRITY_CONFLICT"]);
  });

  it("rejects modified evidence before submitting a transaction", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const event = createEvent("product_quality_evidence");
    (event.evidence_payload as VersionedEvidence).event_type = "delivery_confirmed";

    const outcome = await processClaimedTraceabilityEvent(event, {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 5),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    });
    assert.equal(outcome, "failed");
    assert.deepEqual(repository.errors, ["EVIDENCE_HASH_MISMATCH"]);
    assert.equal(await contract.getFunction("eventCount")(), 0n);
  });

  it("rejects a mismatched chain, contract, or unauthorized signer before submission", async () => {
    const { signer, unauthorizedSigner, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 4),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };
    const wrongChain = createEvent("order_created");
    wrongChain.chain_id = "1";
    assert.equal(await processClaimedTraceabilityEvent(wrongChain, options), "failed");
    assert.deepEqual(repository.errors, ["CONFIG_INVALID"]);
    assert.equal(await contract.getFunction("eventCount")(), 0n);

    repository.errors.length = 0;
    const wrongContract = createEvent("order_created");
    wrongContract.contract_address = "0x0000000000000000000000000000000000000001";
    assert.equal(await processClaimedTraceabilityEvent(wrongContract, options), "failed");
    assert.deepEqual(repository.errors, ["CONFIG_INVALID"]);
    assert.equal(await contract.getFunction("eventCount")(), 0n);

    repository.errors.length = 0;
    assert.equal(await processClaimedTraceabilityEvent(createEvent("order_created"), {
      ...options,
      signer: unauthorizedSigner as Signer,
    }), "failed");
    assert.deepEqual(repository.errors, ["CONFIG_INVALID"]);
    assert.equal(await contract.getFunction("eventCount")(), 0n);
  });

  it("defers events if the signer lease is busy and retries transient lookup failures", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 6),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };

    repository.signerLeaseAvailable = false;
    assert.equal(
      await processClaimedTraceabilityEvent(createEvent("order_created"), options),
      "retry_scheduled",
    );
    assert.deepEqual(repository.errors, ["SIGNER_LOCK_BUSY"]);
    repository.signerLeaseAvailable = true;
    repository.errors.length = 0;

    const parentId = randomUUID();
    repository.addParent({
      id: parentId,
      event_type: "order_created",
      evidence_schema_version: 1,
    });
    repository.failDescriptorLookup = true;
    assert.equal(
      await processClaimedTraceabilityEvent(createEvent("supplier_allocation", parentId), options),
      "retry_scheduled",
    );
    assert.deepEqual(repository.errors, ["RPC_UNAVAILABLE"]);
    assert.equal(await contract.getFunction("eventCount")(), 0n);
  });

  it("retries transient RPC reads with a bounded delay and does not retry permanent errors", async () => {
    let attempts = 0;
    const result = await withBoundedRpcReadRetries(async () => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error("request timed out"), { code: "TIMEOUT" });
      return "recovered";
    });
    assert.equal(result, "recovered");
    assert.equal(attempts, 3);

    attempts = 0;
    await assert.rejects(() => withBoundedRpcReadRetries(async () => {
      attempts += 1;
      throw Object.assign(new Error("execution reverted"), { code: "CALL_EXCEPTION" });
    }));
    assert.equal(attempts, 1);
  });

  it("processes multi-event batches serially and releases the signer between events", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 12),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };
    const events = Array.from({ length: 5 }, () => createEvent("order_created"));
    const outcomes = [];
    for (const event of events) {
      outcomes.push(await processClaimedTraceabilityEvent(event, options));
    }

    assert.deepEqual(outcomes, Array(5).fill("submitted"));
    assert.equal(await contract.getFunction("eventCount")(), 5n);
    assert.equal(repository.signerLeaseReleases, 5);
  });

  it("prevents concurrent submissions and refuses stale lease release", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 13),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };
    const concurrent = await Promise.all([
      processClaimedTraceabilityEvent(createEvent("order_created"), options),
      processClaimedTraceabilityEvent(createEvent("supplier_allocation"), options),
    ]);
    assert.equal(concurrent.filter(outcome => outcome === "submitted").length, 1);
    assert.equal(concurrent.filter(outcome => outcome === "retry_scheduled").length, 1);
    assert.equal(await contract.getFunction("eventCount")(), 1n);

    repository.expireSignerLease();
    const staleLease = await repository.acquireSignerLease(address, 60);
    assert.ok(staleLease);
    repository.expireSignerLease();
    const currentLease = await repository.acquireSignerLease(address, 60);
    assert.ok(currentLease);
    await repository.releaseSignerLease(address, staleLease!);
    assert.equal(await repository.acquireSignerLease(address, 60), null);
    await repository.releaseSignerLease(address, currentLease!);
    assert.equal(repository.signerLeaseReleases, 2);
  });

  it("resolves parent event IDs using their own event type", async () => {
    const { signer, contract, provider, address } = await deploy();
    const repository = new MemoryOutbox();
    const parent = {
      id: randomUUID(),
      event_type: "order_created" as const,
      evidence_schema_version: 1,
    };
    repository.addParent(parent);
    const parentEvidence: VersionedEvidence = {
      schema_version: 1,
      event_type: "order_created",
      occurred_at: "2026-12-04T10:00:00.000000Z",
      salt: randomUUID(),
    };
    const parentEventId = createDeterministicEventId(parent.event_type, parent.id);
    await contract.getFunction("anchorEvent")(
      parentEventId,
      1,
      deriveOpaqueReference(parent.id, Buffer.alloc(32, 7)),
      `0x${"0".repeat(64)}`,
      hashEvidence(parentEvidence),
    );
    const event = createEvent("supplier_allocation", parent.id);
    const options = {
      contract: contract as unknown as Contract,
      contractAddress: address,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 7),
      chainId: 31337n,
      confirmations: 1,
      deploymentBlock: 0,
    };

    assert.equal(await processClaimedTraceabilityEvent(event, options), "submitted");
    const eventId = createDeterministicEventId(event.event_type, event.id);
    const record = await contract.getFunction("getTraceEvent")(eventId);
    assert.equal(record[2], createDeterministicEventId(parent.event_type, parent.id));
  });
});
