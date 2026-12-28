import {
  canonicalDigest,
  DIGEST_DOMAINS,
  evaluatePolicy,
  type ProposeActionInput,
  type RefusalEnvelope,
  type TraceRef,
} from "@archwayai/action-ledger-core";
import type pg from "pg";
import type { ActionRow, ReceiptRow, EvalContext } from "./service.ts";

export class ServiceError extends Error {
  readonly status: number;
  readonly envelope: RefusalEnvelope;
  constructor(status: number, envelope: RefusalEnvelope) {
    super(`${envelope.code}: ${envelope.message}`);
    this.name = "ServiceError";
    this.status = status;
    this.envelope = envelope;
  }
}

export async function requireActionTx(
  client: pg.PoolClient,
  orgId: string,
  actionId: string,
  mode: "read" | "update",
  missing?: { message: string; next_action: string },
) {
  const res = await client.query<ActionRow>(
    mode === "update"
      ? `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 FOR UPDATE`
      : `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 LIMIT 1`,
    [orgId, actionId],
  );
  const row = res.rows[0];
  if (!row)
    throw new ServiceError(404, {
      code: "action_not_found",
      message: missing?.message ?? "Action not found.",
      retryable: false,
      next_action: missing?.next_action ?? "Verify the action ID and organization scope.",
    });
  return row;
}

export async function findReplayTx(
  client: pg.PoolClient,
  orgId: string,
  idempotencyKey: string,
  idemDigest: string | null,
) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `al_idem:${orgId}:${idempotencyKey}`,
  ]);

  const existing = await client.query<ActionRow>(
    `SELECT * FROM al_actions WHERE org_id = $1 AND idempotency_key = $2 FOR UPDATE`,
    [orgId, idempotencyKey],
  );
  const row = existing.rows[0];
  if (!row) return;
  if (row.idempotency_digest !== idemDigest) {
    throw new ServiceError(409, {
      code: "idempotency_conflict",
      message: "Idempotency-Key was already used with a different action payload.",
      retryable: false,
      next_action: "Generate a fresh Idempotency-Key for the new payload.",
    });
  }
  const rec = await client.query<ReceiptRow>(
    `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq DESC LIMIT 1`,
    [orgId, row.id],
  );
  return { row, receipt: rec.rows[0]! };
}

export function receiptTraceRef(
  trace: TraceRef | undefined | null,
): Record<string, string> | undefined {
  if (!trace) return undefined;
  const out: Record<string, string> = {};
  if (trace.provider) out["provider"] = trace.provider;
  if (trace.traceId) out["traceId"] = trace.traceId;
  if (trace.spanId) out["spanId"] = trace.spanId;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function actionDigest(
  input: Pick<ProposeActionInput, "action" | "target" | "input" | "amountCents" | "currency">,
) {
  return canonicalDigest(DIGEST_DOMAINS.actionPayload, {
    action: input.action,
    target: input.target,
    input: input.input,
    amountCents: input.amountCents ?? null,
    currency: input.currency ?? null,
  });
}

export function evaluateAction(
  input: Pick<ProposeActionInput, "action" | "risk" | "amountCents">,
  agentId: string,
  context: EvalContext,
  requireApproval = false,
) {
  return evaluatePolicy({
    action: input.action,
    risk: input.risk,
    agentId,
    ...(requireApproval ? { requireApproval: true } : {}),
    ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
    dailyAutoSpendCents: context.dailyAutoSpendCents,
    policy: context.policy,
    activeSwitches: context.activeSwitches,
  });
}
