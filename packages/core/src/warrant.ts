import { createHmac, timingSafeEqual } from "node:crypto";
import { DIGEST_RE, canonicalize } from "./canonical.ts";

/**
 * Signed single-use execution warrant (`war_v1.<base64url-json>.<base64url-hmac-sha256>`).
 *
 * Binds `warrantId`, `actionId`, `orgId`, `agentId`, `action`, `payloadSha256`, `issuedAt`, and `expiresAt`.
 * Verifiable offline by any downstream proxy/connector holding the shared HMAC key, while
 * Action Ledger server enforces single-use atomically in Postgres on consumption.
 */

const TOKEN_PREFIX = "war_v1";
const MIN_SECRET_BYTES = 32;

export interface WarrantClaims {
  readonly warrantId: string;
  readonly actionId: string;
  readonly orgId: string;
  readonly agentId: string;
  readonly action: string;
  readonly payloadSha256: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export type WarrantVerifyResult =
  | { readonly ok: true; readonly claims: WarrantClaims }
  | { readonly ok: false; readonly reason: string };

function assertSecret(secret: string): void {
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new RangeError(`warrant secret must be at least ${MIN_SECRET_BYTES} UTF-8 bytes`);
  }
}

function signBody(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${TOKEN_PREFIX}.${encodedPayload}`, "utf8")
    .digest("base64url");
}

export function signWarrant(claims: WarrantClaims, secret: string): string {
  assertSecret(secret);
  if (!DIGEST_RE.test(claims.payloadSha256)) {
    throw new RangeError("warrant payloadSha256 must be 64 lowercase hex chars");
  }
  const encodedPayload = Buffer.from(canonicalize(claims), "utf8").toString("base64url");
  const sig = signBody(encodedPayload, secret);
  return `${TOKEN_PREFIX}.${encodedPayload}.${sig}`;
}

export function verifyWarrantToken(
  token: string,
  secret: string,
  opts: {
    now?: Date;
    expectedOrgId?: string;
    expectedActionId?: string;
    expectedAgentId?: string;
    expectedAction?: string;
    expectedPayloadSha256?: string;
  } = {},
): WarrantVerifyResult {
  assertSecret(secret);
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false, reason: "malformed_warrant" };
  }
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return { ok: false, reason: "malformed_warrant" };
  }

  const expectedSig = signBody(encodedPayload, secret);
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid_payload_json" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_payload_shape" };
  }
  const c = parsed as Record<string, unknown>;
  for (const key of [
    "warrantId",
    "actionId",
    "orgId",
    "agentId",
    "action",
    "payloadSha256",
    "issuedAt",
    "expiresAt",
  ] as const) {
    if (typeof c[key] !== "string" || c[key].length === 0) {
      return { ok: false, reason: `missing_${key}` };
    }
  }
  const claims = c as unknown as WarrantClaims;
  if (!DIGEST_RE.test(claims.payloadSha256)) {
    return { ok: false, reason: "invalid_payload_sha256" };
  }

  const expMs = Date.parse(claims.expiresAt);
  if (Number.isNaN(expMs)) return { ok: false, reason: "invalid_expires_at" };
  const nowMs = (opts.now ?? new Date()).getTime();
  if (nowMs >= expMs) return { ok: false, reason: "warrant_expired" };

  if (opts.expectedOrgId !== undefined && claims.orgId !== opts.expectedOrgId) {
    return { ok: false, reason: "org_mismatch" };
  }
  if (opts.expectedActionId !== undefined && claims.actionId !== opts.expectedActionId) {
    return { ok: false, reason: "action_id_mismatch" };
  }
  if (opts.expectedAgentId !== undefined && claims.agentId !== opts.expectedAgentId) {
    return { ok: false, reason: "agent_id_mismatch" };
  }
  if (opts.expectedAction !== undefined && claims.action !== opts.expectedAction) {
    return { ok: false, reason: "action_mismatch" };
  }
  if (
    opts.expectedPayloadSha256 !== undefined &&
    claims.payloadSha256 !== opts.expectedPayloadSha256
  ) {
    return { ok: false, reason: "payload_digest_mismatch" };
  }

  return { ok: true, claims };
}
