import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type TraceabilityEventType =
  | "product_quality_evidence"
  | "order_created"
  | "supplier_allocation"
  | "consignment_verified"
  | "verification_rejected"
  | "verification_resolution"
  | "dispatch_confirmed"
  | "delivery_confirmed";

const eventTypes: readonly TraceabilityEventType[] = [
  "product_quality_evidence",
  "order_created",
  "supplier_allocation",
  "consignment_verified",
  "verification_rejected",
  "verification_resolution",
  "dispatch_confirmed",
  "delivery_confirmed",
];

export interface VersionedEvidence {
  schema_version: number;
  [key: string]: unknown;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Evidence numbers must be finite.");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value !== "object") {
    throw new TypeError("Evidence must contain only JSON-compatible values.");
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Evidence objects must be plain JSON objects.");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    throw new TypeError("Evidence objects cannot contain symbol keys.");
  }
  const sortedKeys = (keys as string[]).sort();
  const entries = sortedKeys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new TypeError("Evidence properties must be enumerable data properties.");
    }
    return `${JSON.stringify(key)}:${canonicalJson(descriptor.value)}`;
  });
  return `{${entries.join(",")}}`;
}

function assertVersionedEvidence(evidence: VersionedEvidence): void {
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    !Number.isSafeInteger(evidence.schema_version) ||
    evidence.schema_version < 1
  ) {
    throw new TypeError("Evidence must include a positive integer schema_version.");
  }
}

export function canonicalizeEvidence(evidence: VersionedEvidence): string {
  assertVersionedEvidence(evidence);
  return canonicalJson(evidence);
}

export function hashEvidence(evidence: VersionedEvidence): `0x${string}` {
  return `0x${createHash("sha256").update(canonicalizeEvidence(evidence), "utf8").digest("hex")}`;
}

export function verifyEvidenceHash(
  evidence: VersionedEvidence,
  expectedHash: string,
): boolean {
  if (!/^0x[0-9a-f]{64}$/i.test(expectedHash)) {
    throw new TypeError("Expected evidence hash must be a 32-byte hexadecimal value.");
  }
  const actual = Buffer.from(hashEvidence(evidence).slice(2), "hex");
  const expected = Buffer.from(expectedHash.slice(2), "hex");
  return timingSafeEqual(actual, expected);
}

export function createDeterministicEventId(
  eventType: TraceabilityEventType,
  opaqueSourceEventId: string,
  schemaVersion = 1,
): `0x${string}` {
  if (
    !eventTypes.includes(eventType) ||
    !opaqueSourceEventId ||
    !Number.isSafeInteger(schemaVersion) ||
    schemaVersion < 1
  ) {
    throw new TypeError("A source event reference and positive schema version are required.");
  }
  const descriptor = {
    domain: "agribridge.traceability.event-id",
    schema_version: schemaVersion,
    event_type: eventType,
    source_event_id: opaqueSourceEventId,
  };
  return `0x${createHash("sha256").update(canonicalJson(descriptor), "utf8").digest("hex")}`;
}

export function deriveOpaqueReference(
  sourceId: string,
  hmacKey: Uint8Array,
): `0x${string}` {
  if (!sourceId || hmacKey.byteLength < 32) {
    throw new TypeError("A source identifier and at least 32 bytes of HMAC key are required.");
  }
  return `0x${createHmac("sha256", hmacKey)
    .update("agribridge.traceability.opaque-reference.v1\0", "utf8")
    .update(sourceId, "utf8")
    .digest("hex")}`;
}
