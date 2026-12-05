import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { describe, it } from "mocha";
import { Contract, type Provider, type Signer } from "ethers";
import { network } from "hardhat";
import {
  processClaimedTraceabilityEvent,
  type ClaimedTraceabilityEvent,
  type TraceabilityErrorCode,
  type TraceabilityOutboxRepository,
} from "../src/outbox-worker.js";
import { createDeterministicEventId } from "../src/evidence.js";

const enabled = process.env.AGRIBRIDGE_PG_B2_INTEGRATION === "1";
const postgresWorkerSuite = enabled ? describe : describe.skip;
const pgBin = process.env.AGRIBRIDGE_PG_BIN
  ?? "D:\\postgresql-17.12-2-windows-x64-binaries\\pgsql\\bin";
const psql = `${pgBin}\\psql.exe`;
const psqlArgs = [
  "-X", "-q", "-h", "127.0.0.1", "-p", process.env.AGRIBRIDGE_PG_PORT ?? "55432",
  "-U", "postgres", "-d", "agribridge_validation", "-v", "ON_ERROR_STOP=1",
  "-A", "-t",
];

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function query(sql: string): string {
  return execFileSync(psql, [...psqlArgs, "-c", sql], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

class PostgresOutbox implements TraceabilityOutboxRepository {
  failNextSubmissionPersistence = false;

  private rpc(sql: string): string {
    return query(`BEGIN; SET LOCAL ROLE service_role; ${sql}; COMMIT;`);
  }

  async claim(): Promise<ClaimedTraceabilityEvent[]> {
    const result = this.rpc(`
      SELECT COALESCE(json_agg(claimed), '[]'::JSON)::TEXT
      FROM public.claim_blockchain_traceability_events(1, 30) AS claimed
    `);
    return JSON.parse(result) as ClaimedTraceabilityEvent[];
  }

  async getDescriptor(id: string) {
    const result = this.rpc(`
      SELECT COALESCE(row_to_json(event), 'null'::JSON)::TEXT
      FROM public.get_blockchain_traceability_event_descriptor('${id}'::UUID) AS event
    `);
    return JSON.parse(result);
  }

  async acquireSignerLease(address: string, leaseSeconds: number): Promise<string | null> {
    const result = this.rpc(`
      SELECT public.acquire_blockchain_traceability_signer_lease(
        ${sqlLiteral(address)}, ${leaseSeconds}
      )::TEXT
    `);
    return result || null;
  }

  async releaseSignerLease(address: string, leaseId: string): Promise<void> {
    assert.equal(this.rpc(`
      SELECT public.release_blockchain_traceability_signer_lease(
        ${sqlLiteral(address)}, '${leaseId}'::UUID
      )::TEXT
    `), "true");
  }

  async markSubmitted(
    eventId: string,
    leaseId: string,
    transactionHash: string,
    chainId: string,
    contractAddress: string,
  ): Promise<void> {
    if (this.failNextSubmissionPersistence) {
      this.failNextSubmissionPersistence = false;
      throw new Error("simulated local database interruption after broadcast");
    }
    assert.equal(this.rpc(`
      SELECT public.mark_blockchain_traceability_submitted(
        '${eventId}'::UUID, '${leaseId}'::UUID, ${sqlLiteral(transactionHash)},
        ${chainId}::NUMERIC, ${sqlLiteral(contractAddress)}
      )::TEXT
    `), "true");
  }

  async markConfirmed(
    eventId: string,
    leaseId: string,
    transactionHash: string,
    chainId: string,
    contractAddress: string,
    blockNumber: number,
    blockHash: string,
  ): Promise<void> {
    assert.equal(this.rpc(`
      SELECT public.confirm_blockchain_traceability_event(
        '${eventId}'::UUID, '${leaseId}'::UUID, ${sqlLiteral(transactionHash)},
        ${chainId}::NUMERIC, ${sqlLiteral(contractAddress)},
        ${blockNumber}, ${sqlLiteral(blockHash)}
      )::TEXT
    `), "true");
  }

  async fail(
    eventId: string,
    leaseId: string,
    errorCode: TraceabilityErrorCode,
    retryable: boolean,
  ): Promise<void> {
    const result = this.rpc(`
      SELECT public.fail_blockchain_traceability_event(
        '${eventId}'::UUID, '${leaseId}'::UUID,
        ${sqlLiteral(errorCode)}, ${retryable}
      )::TEXT
    `);
    assert.ok(["pending", "submitted", "confirmed", "failed", "integrity_conflict"].includes(result));
  }

  async markReorged(
    eventId: string,
    leaseId: string,
    blockNumber: number,
    observedBlockHash: string | null,
  ): Promise<void> {
    const hash = observedBlockHash === null ? "NULL::TEXT" : sqlLiteral(observedBlockHash);
    assert.equal(this.rpc(`
      SELECT public.mark_blockchain_traceability_reorged(
        '${eventId}'::UUID, '${leaseId}'::UUID, ${blockNumber}, ${hash}
      )::TEXT
    `), "true");
  }
}

postgresWorkerSuite("actual PostgreSQL-to-local-Hardhat worker integration", () => {
  it("reconciles an interrupted submission, confirms it, and retries confirmed-event checks safely", async () => {
    const { ethers } = await network.getOrCreate();
    const [signer] = await ethers.getSigners();
    const contract = await ethers.deployContract("AgriBridgeTraceability");
    await contract.waitForDeployment();
    const contractAddress = await contract.getAddress();
    const provider = ethers.provider;
    const repository = new PostgresOutbox();
    const signerAddress = await signer.getAddress();
    query(`UPDATE public.blockchain_traceability_signer_leases
      SET lease_until = NOW() - INTERVAL '1 second'
      WHERE lower(signer_address) = lower(${sqlLiteral(signerAddress)})`);
    const revision = `hardhat-${randomUUID()}`;
    const eventId = query(`
      SELECT public.enqueue_traceability_event(
        'product_quality_evidence', 'product_quality_assessments',
        'a2000000-0000-4000-8000-000000000001'::UUID, ${sqlLiteral(revision)},
        'a2000000-0000-4000-8000-000000000001'::UUID, NULL, NULL,
        'a1000000-0000-4000-8000-000000000001'::UUID, NULL,
        NULL, NULL, NULL,
        public.traceability_opaque_ref(
          'product', 'a2000000-0000-4000-8000-000000000001'::UUID
        ),
        NULL,
        (
          SELECT evidence_payload - 'salt'
          FROM public.blockchain_traceability_outbox
          WHERE product_id = 'a2000000-0000-4000-8000-000000000001'
            AND source_table = 'product_quality_assessments'
          ORDER BY created_at LIMIT 1
        )
      )::TEXT
    `);
    query(`
      UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() + INTERVAL '1 day'
      WHERE status IN ('pending', 'submitted', 'confirmed');
      UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW(), lease_id = NULL, lease_until = NULL
      WHERE id = '${eventId}'::UUID
    `);

    const options = {
      contract: contract as unknown as Contract,
      contractAddress,
      provider,
      signer: signer as Signer,
      repository,
      referenceHmacKey: Buffer.alloc(32, 23),
      chainId: 31337n,
      confirmations: 2,
      deploymentBlock: 0,
    };

    repository.failNextSubmissionPersistence = true;
    const [pending] = await repository.claim();
    assert.equal(pending.id, eventId);
    assert.equal(pending.status, "pending");
    assert.equal(
      await processClaimedTraceabilityEvent(pending, options),
      "retry_scheduled",
    );
    assert.equal(await contract.getFunction("eventCount")(), 1n);
    const interruptedRow = JSON.parse(query(`
      SELECT row_to_json(event)::TEXT
      FROM (
        SELECT status, transaction_hash
        FROM public.blockchain_traceability_outbox
        WHERE id = '${eventId}'::UUID
      ) AS event
    `)) as { status: string; transaction_hash: string | null };
    assert.deepEqual(interruptedRow, { status: "pending", transaction_hash: null });
    query(`UPDATE public.blockchain_traceability_signer_leases
      SET lease_until = NOW() - INTERVAL '1 second'
      WHERE lower(signer_address) = lower(${sqlLiteral(signerAddress)})`);

    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
    const [reconciled] = await repository.claim();
    assert.equal(reconciled.id, eventId);
    assert.equal(
      await processClaimedTraceabilityEvent(reconciled, options),
      "submitted",
    );
    assert.equal(query(`
      SELECT status FROM public.blockchain_traceability_outbox
      WHERE id = '${eventId}'::UUID
    `), "submitted");

    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
    const [firstReceiptPoll] = await repository.claim();
    assert.equal(firstReceiptPoll.id, eventId);
    assert.equal(firstReceiptPoll.status, "submitted");
    assert.equal(
      await processClaimedTraceabilityEvent(firstReceiptPoll, options),
      "submitted",
    );
    const firstPollCounters = JSON.parse(query(`
      SELECT row_to_json(event)::TEXT
      FROM (
        SELECT status, submission_attempts, receipt_poll_attempts
        FROM public.blockchain_traceability_outbox
        WHERE id = '${eventId}'::UUID
      ) AS event
    `)) as {
      status: string;
      submission_attempts: number;
      receipt_poll_attempts: number;
    };
    assert.deepEqual(firstPollCounters, {
      status: "submitted",
      submission_attempts: 2,
      receipt_poll_attempts: 1,
    });

    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
    const [connectivityFailurePoll] = await repository.claim();
    const unavailableProvider = new Proxy(provider, {
      get(target, property) {
        if (property === "getLogs") {
          return async () => { throw new Error("temporary local RPC failure"); };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Provider;
    assert.equal(
      await processClaimedTraceabilityEvent(connectivityFailurePoll, {
        ...options,
        provider: unavailableProvider,
      }),
      "retry_scheduled",
    );
    const failedPollCounters = JSON.parse(query(`
      SELECT row_to_json(event)::TEXT
      FROM (
        SELECT status, submission_attempts, receipt_poll_attempts,
          last_error_code, retry_after > NOW() AS backoff_scheduled
        FROM public.blockchain_traceability_outbox
        WHERE id = '${eventId}'::UUID
      ) AS event
    `)) as {
      status: string;
      submission_attempts: number;
      receipt_poll_attempts: number;
      last_error_code: string;
      backoff_scheduled: boolean;
    };
    assert.deepEqual(failedPollCounters, {
      status: "submitted",
      submission_attempts: 2,
      receipt_poll_attempts: 2,
      last_error_code: "RPC_UNAVAILABLE",
      backoff_scheduled: true,
    });

    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
    await provider.send("evm_mine", []);
    const [finalReceiptPoll] = await repository.claim();
    assert.equal(finalReceiptPoll.id, eventId);
    assert.equal(
      await processClaimedTraceabilityEvent(finalReceiptPoll, options),
      "confirmed",
    );
    assert.equal(query(`
      SELECT status FROM public.blockchain_traceability_outbox
      WHERE id = '${eventId}'::UUID
    `), "confirmed");
    const confirmedRow = JSON.parse(query(`
      SELECT row_to_json(event)::TEXT
      FROM (
        SELECT status, transaction_hash, chain_id, contract_address,
          confirmation_block_number, confirmation_block_hash, submission_attempts,
          receipt_poll_attempts
        FROM public.blockchain_traceability_outbox
        WHERE id = '${eventId}'::UUID
      ) AS event
    `)) as {
      status: string;
      transaction_hash: string;
      chain_id: number;
      contract_address: string;
      confirmation_block_number: number;
      confirmation_block_hash: string;
      submission_attempts: number;
      receipt_poll_attempts: number;
    };
    assert.equal(confirmedRow.status, "confirmed");
    assert.match(confirmedRow.transaction_hash, /^0x[0-9a-f]{64}$/i);
    assert.equal(confirmedRow.chain_id, 31337);
    assert.equal(confirmedRow.contract_address.toLowerCase(), contractAddress.toLowerCase());
    assert.ok(confirmedRow.confirmation_block_number >= 0);
    assert.match(confirmedRow.confirmation_block_hash, /^0x[0-9a-f]{64}$/i);
    assert.equal(confirmedRow.submission_attempts, 2);
    assert.equal(confirmedRow.receipt_poll_attempts, 3);

    const pendingPeer = query(`
      SELECT id::TEXT FROM public.blockchain_traceability_outbox
      WHERE status = 'pending' AND related_event_id IS NULL AND id <> '${eventId}'::UUID
      ORDER BY created_at, id LIMIT 1
    `);
    assert.match(pendingPeer, /^[0-9a-f-]{36}$/i);
    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id IN ('${eventId}'::UUID, '${pendingPeer}'::UUID)`);
    const [priorityClaim] = await repository.claim();
    assert.equal(priorityClaim.id, pendingPeer, "pending work must be claimed before confirmed-event reconciliation");
    query(`UPDATE public.blockchain_traceability_outbox
      SET lease_id = NULL, lease_until = NULL, retry_after = NOW() + INTERVAL '1 day'
      WHERE id = '${pendingPeer}'::UUID;
      UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      query(`UPDATE public.blockchain_traceability_outbox
        SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
      const [confirmed] = await repository.claim();
      assert.equal(confirmed.id, eventId);
      assert.equal(confirmed.status, "confirmed");
      const unavailableProvider = new Proxy(provider, {
        get(target, property) {
          if (property === "getLogs") {
            return async () => { throw new Error("temporary local RPC failure"); };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Provider;
      assert.equal(await processClaimedTraceabilityEvent(confirmed, {
        ...options,
        provider: unavailableProvider,
      }), "retry_scheduled");
      const counters = JSON.parse(query(`
        SELECT row_to_json(event)::TEXT
        FROM (
          SELECT status, submission_attempts, reconciliation_attempts
          FROM public.blockchain_traceability_outbox
          WHERE id = '${eventId}'::UUID
        ) AS event
      `)) as {
        status: string;
        submission_attempts: number;
        reconciliation_attempts: number;
      };
      assert.equal(counters.status, "confirmed");
      assert.equal(counters.submission_attempts, 2);
      assert.equal(counters.reconciliation_attempts, attempt);
    }

    query(`UPDATE public.blockchain_traceability_outbox
      SET retry_after = NOW() WHERE id = '${eventId}'::UUID`);
    const [recheck] = await repository.claim();
    assert.equal(
      await processClaimedTraceabilityEvent(recheck, options),
      "confirmed",
    );
    assert.equal(
      await contract.getFunction("hasEvent")(
        createDeterministicEventId("product_quality_evidence", eventId),
      ),
      true,
    );
  });
});
