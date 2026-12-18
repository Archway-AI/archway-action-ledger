import { DIGEST_DOMAINS, DIGEST_RE, canonicalDigest } from "./canonical.ts";

/**
 * PII-free, append-only, hash-chained receipt construction and offline chain verification.
 */

export const GENESIS_PREV_HASH = "0".repeat(64);

export const RECEIPT_VERBS = [
  "action.proposed",
  "action.recorded",
  "action.approved",
  "action.declined",
  "action.denied",
  "action.warrant_issued",
  "action.succeeded",
  "action.failed",
  "action.outcome_unknown",
  "action.outcome_updated",
  "action.reconciled",
  "action.expired",
  "feedback.recorded",
  "kill_switch.engaged",
  "kill_switch.released",
  "policy.updated",
  "api_key.created",
  "api_key.revoked",
] as const;

export type ReceiptVerb = (typeof RECEIPT_VERBS)[number];
export type ReceiptActorType = "human" | "agent" | "system";

export interface ReceiptRecord {
  readonly id: string;
  readonly orgId: string;
  readonly seq: number;
  readonly verb: ReceiptVerb;
  readonly actionId: string | null;
  readonly actorType: ReceiptActorType;
  readonly actorId: string;
  readonly payloadSha256: string | null;
  readonly subjectRef: string | null;
  readonly bodyDigest: string;
  readonly body: Record<string, unknown>;
  readonly createdAt: string;
  readonly prevHash: string;
  readonly hash: string;
}

export interface BuildReceiptInput {
  readonly id: string;
  readonly orgId: string;
  readonly seq: number;
  readonly verb: ReceiptVerb;
  readonly actionId: string | null;
  readonly actorType: ReceiptActorType;
  readonly actorId: string;
  readonly payloadSha256: string | null;
  readonly subjectRef: string | null;
  readonly body: Record<string, unknown>;
  readonly createdAt: string;
  readonly prevHash: string;
}

export function computeReceiptBodyDigest(body: Record<string, unknown>): string {
  return canonicalDigest(DIGEST_DOMAINS.receiptBody, body);
}

export function computeReceiptHash(fields: Omit<ReceiptRecord, "body" | "hash">): string {
  return canonicalDigest(DIGEST_DOMAINS.receiptEnvelope, {
    id: fields.id,
    orgId: fields.orgId,
    seq: fields.seq,
    verb: fields.verb,
    actionId: fields.actionId,
    actorType: fields.actorType,
    actorId: fields.actorId,
    payloadSha256: fields.payloadSha256,
    subjectRef: fields.subjectRef,
    bodyDigest: fields.bodyDigest,
    createdAt: fields.createdAt,
    prevHash: fields.prevHash,
  });
}

export function buildReceipt(input: BuildReceiptInput): ReceiptRecord {
  if (!Number.isSafeInteger(input.seq) || input.seq < 1) {
    throw new RangeError(`receipt seq must be a positive integer (got ${input.seq})`);
  }
  if (!DIGEST_RE.test(input.prevHash)) {
    throw new RangeError("receipt prevHash must be 64 lowercase hex characters");
  }
  if (input.payloadSha256 !== null && !DIGEST_RE.test(input.payloadSha256)) {
    throw new RangeError("receipt payloadSha256 must be 64 lowercase hex characters or null");
  }
  const bodyDigest = computeReceiptBodyDigest(input.body);
  const hash = computeReceiptHash({
    id: input.id,
    orgId: input.orgId,
    seq: input.seq,
    verb: input.verb,
    actionId: input.actionId,
    actorType: input.actorType,
    actorId: input.actorId,
    payloadSha256: input.payloadSha256,
    subjectRef: input.subjectRef,
    bodyDigest,
    createdAt: input.createdAt,
    prevHash: input.prevHash,
  });
  return {
    ...input,
    bodyDigest,
    hash,
  };
}

/** Verifies an individual receipt's `bodyDigest` and envelope `hash` offline (useful for filtered subsets). */
export function verifyReceiptRecord(
  r: ReceiptRecord,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  try {
    const recomputedBody = computeReceiptBodyDigest(r.body);
    if (recomputedBody !== r.bodyDigest) {
      return { ok: false, reason: "body_digest_mismatch" };
    }
    const recomputedHash = computeReceiptHash({
      id: r.id,
      orgId: r.orgId,
      seq: r.seq,
      verb: r.verb,
      actionId: r.actionId,
      actorType: r.actorType,
      actorId: r.actorId,
      payloadSha256: r.payloadSha256,
      subjectRef: r.subjectRef,
      bodyDigest: r.bodyDigest,
      createdAt: r.createdAt,
      prevHash: r.prevHash,
    });
    if (recomputedHash !== r.hash) {
      return { ok: false, reason: "envelope_hash_mismatch" };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: `canonicalization_error:${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface ChainVerificationError {
  readonly index: number;
  readonly seq: number;
  readonly reason: string;
}

export interface ChainVerificationResult {
  readonly ok: boolean;
  readonly count: number;
  readonly orgId: string | null;
  readonly headSeq: number;
  readonly headHash: string;
  readonly errors: readonly ChainVerificationError[];
}

/**
 * Verifies a full or partial receipt chain completely offline (no DB or network required).
 * Checks org consistency, gapless sequence numbers, prevHash linkage, bodyDigest, and envelope hash.
 */
export function verifyReceiptChain(
  receipts: readonly ReceiptRecord[],
  opts: { expectedOrgId?: string; startSeq?: number; expectedPrevHash?: string } = {},
): ChainVerificationResult {
  const startSeq = opts.startSeq ?? 1;
  let expectedPrev = opts.expectedPrevHash ?? GENESIS_PREV_HASH;
  let expectedOrg = opts.expectedOrgId ?? receipts[0]?.orgId ?? null;
  const errors: ChainVerificationError[] = [];

  if (receipts.length === 0) {
    return {
      ok: true,
      count: 0,
      orgId: expectedOrg,
      headSeq: startSeq - 1,
      headHash: expectedPrev,
      errors: [],
    };
  }

  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i]!;
    const expectedSeq = startSeq + i;

    if (expectedOrg === null) expectedOrg = r.orgId;
    if (r.orgId !== expectedOrg) {
      errors.push({ index: i, seq: r.seq, reason: `org_mismatch:${r.orgId}!=${expectedOrg}` });
    }
    if (r.seq !== expectedSeq) {
      errors.push({ index: i, seq: r.seq, reason: `seq_gap:expected_${expectedSeq}` });
    }
    if (r.prevHash !== expectedPrev) {
      errors.push({ index: i, seq: r.seq, reason: "prev_hash_mismatch" });
    }

    const recCheck = verifyReceiptRecord(r);
    if (!recCheck.ok) {
      errors.push({ index: i, seq: r.seq, reason: recCheck.reason });
    }

    expectedPrev = r.hash;
  }

  const last = receipts[receipts.length - 1]!;
  return {
    ok: errors.length === 0,
    count: receipts.length,
    orgId: expectedOrg,
    headSeq: last.seq,
    headHash: last.hash,
    errors,
  };
}
