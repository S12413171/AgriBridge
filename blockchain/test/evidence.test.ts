import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  canonicalizeEvidence,
  createDeterministicEventId,
  deriveOpaqueReference,
  hashEvidence,
  verifyEvidenceHash,
} from "../src/evidence.js";

describe("canonical evidence utilities", () => {
  it("serializes object keys consistently and hashes the canonical form", () => {
    const first = { schema_version: 1, result: { freshness: 88, grade: "A" } };
    const reordered = { result: { grade: "A", freshness: 88 }, schema_version: 1 };
    assert.equal(canonicalizeEvidence(first), canonicalizeEvidence(reordered));
    assert.equal(hashEvidence(first), hashEvidence(reordered));
    assert.equal(verifyEvidenceHash(reordered, hashEvidence(first)), true);
  });

  it("detects changed off-chain evidence and rejects non-canonical inputs", () => {
    const original = { schema_version: 1, freshness: 88 };
    const changed = { schema_version: 1, freshness: 87 };
    assert.equal(verifyEvidenceHash(changed, hashEvidence(original)), false);
    assert.throws(() => hashEvidence({ schema_version: 1, value: Number.NaN }), /finite/);
    assert.throws(() => hashEvidence({ value: "missing schema" } as never), /schema_version/);
    assert.throws(() => verifyEvidenceHash(original, "not-a-hash"), /32-byte/);
  });

  it("derives repeatable event identifiers and opaque references", () => {
    assert.equal(
      createDeterministicEventId("delivery_confirmed", "opaque-event-1"),
      createDeterministicEventId("delivery_confirmed", "opaque-event-1"),
    );
    assert.notEqual(
      createDeterministicEventId("delivery_confirmed", "opaque-event-1"),
      createDeterministicEventId("delivery_confirmed", "opaque-event-2"),
    );
    const key = Buffer.alloc(32, 7);
    assert.equal(deriveOpaqueReference("source-1", key), deriveOpaqueReference("source-1", key));
    assert.notEqual(deriveOpaqueReference("source-1", key), deriveOpaqueReference("source-2", key));
    assert.throws(() => deriveOpaqueReference("source-1", Buffer.alloc(31)), /32 bytes/);
  });
});
