import { randomUUID } from "node:crypto";
import type {
  ChainVerificationResult,
  PolicyEvaluationResult,
  ProposeActionInput,
  ReceiptRecord,
  RefusalEnvelope,
} from "@archwayai/action-ledger-core";

export interface ActionLedgerClientOptions {
  readonly url: string;
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface ActionSnapshot {
  readonly id: string;
  readonly orgId: string;
  readonly action: string;
  readonly target: string;
  readonly payloadSha256: string;
  readonly subjectRef: string | null;
  readonly risk: string;
  readonly amountCents?: number | null;
  readonly currency?: string | null;
  readonly agentId?: string;
  readonly agentName?: string | null;
  readonly runId?: string | null;
  readonly status: string;
  readonly policyReason: string;
  readonly approvalUrl: string;
  readonly createdAt?: string;
  readonly expiresAt: string;
}

export interface PreviewResponse {
  readonly dryRun: true;
  readonly payloadSha256: string;
  readonly policyVersion: number;
  readonly evaluation: PolicyEvaluationResult;
}

export interface ProposeResponse {
  readonly action: ActionSnapshot;
  readonly warrant?: string;
  readonly receipt: ReceiptRecord;
  readonly replayed: boolean;
}

export interface ActionDetailResponse {
  readonly action: ActionSnapshot;
  readonly warrant?: string;
  readonly receipts: readonly ReceiptRecord[];
}

export interface CompleteResponse {
  readonly action: ActionSnapshot;
  readonly receipt: ReceiptRecord;
}

export class ActionLedgerRefusalError extends Error {
  readonly status: number;
  readonly refusal: RefusalEnvelope;
  constructor(status: number, refusal: RefusalEnvelope) {
    super(`${refusal.code}: ${refusal.message}`);
    this.name = "ActionLedgerRefusalError";
    this.status = status;
    this.refusal = refusal;
  }
}

export class ApprovalPendingError extends Error {
  readonly actionId: string;
  readonly approvalUrl: string;
  readonly action: ActionSnapshot;
  constructor(action: ActionSnapshot) {
    super(`Action ${action.id} requires human approval: ${action.approvalUrl}`);
    this.name = "ApprovalPendingError";
    this.actionId = action.id;
    this.approvalUrl = action.approvalUrl;
    this.action = action;
  }
}

export interface GovernOptions {
  /** Wait/poll for human approval up to `waitMs` (0 = return immediately / throw ApprovalPendingError). */
  readonly waitForApprovalMs?: number;
  readonly pollIntervalMs?: number;
  readonly idempotencyKey?: string;
  /** Optional provider reference extractor from your handler's return value (stored in receipt). */
  readonly providerRefOf?: (result: unknown) => string | undefined;
  /** Called immediately when an action enters `pending_approval` (great for posting status in chat). */
  readonly onPendingApproval?: (action: ActionSnapshot) => void | Promise<void>;
}

export interface WarrantHandle {
  readonly token: string;
  readonly actionId: string;
  readonly payloadSha256: string;
}

export type GovernResult<T> =
  | {
      readonly status: "succeeded";
      readonly result: T;
      readonly action: ActionSnapshot;
      readonly receipt: ReceiptRecord;
    }
  | {
      readonly status: "pending_approval";
      readonly action: ActionSnapshot;
      readonly approvalUrl: string;
    };

export function createActionLedger(opts: ActionLedgerClientOptions) {
  const send = opts.fetch ?? fetch;
  const ledgerUrl = opts.url.replace(/\/$/, "");
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${opts.apiKey}`,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;

    const res = await send(`${ledgerUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new ActionLedgerRefusalError(res.status, {
        code: "upstream_non_json",
        message: `Action Ledger returned non-JSON response (HTTP ${res.status}).`,
        retryable: res.status >= 500 || res.status === 429,
        next_action:
          res.status >= 500
            ? "Retry with the same Idempotency-Key."
            : "Verify ACTION_LEDGER_URL points to the Action Ledger API.",
      });
    }
    if (res.status >= 400 && !(method === "POST" && path === "/v1/actions" && res.status === 403)) {
      const ref = json as RefusalEnvelope;
      throw new ActionLedgerRefusalError(res.status, {
        code: ref?.code ?? `http_${res.status}`,
        message: ref?.message ?? `Action Ledger answered HTTP ${res.status}`,
        retryable: ref?.retryable ?? res.status >= 500,
        next_action: ref?.next_action ?? "Inspect refusal details before retrying.",
        ...(ref?.approval_url ? { approval_url: ref.approval_url } : {}),
        ...(ref?.details ? { details: ref.details } : {}),
      });
    }
    return { status: res.status, data: json as T };
  }

  async function preview(spec: ProposeActionInput): Promise<PreviewResponse> {
    const { data } = await request<PreviewResponse>("POST", "/v1/actions?dryRun=true", spec);
    return data;
  }

  async function propose(
    spec: ProposeActionInput,
    idempotencyKey: string = randomUUID(),
  ): Promise<ProposeResponse> {
    const { data } = await request<ProposeResponse>("POST", "/v1/actions", spec, idempotencyKey);
    return data;
  }

  async function getAction(actionId: string): Promise<ActionDetailResponse> {
    const { data } = await request<ActionDetailResponse>(
      "GET",
      `/v1/actions/${encodeURIComponent(actionId)}`,
    );
    return data;
  }

  async function verifyWarrant(
    warrant: string,
  ): Promise<{ ok: true; actionId: string; warrantId: string; payloadSha256: string }> {
    const { data } = await request<{
      ok: true;
      actionId: string;
      warrantId: string;
      payloadSha256: string;
    }>("POST", "/v1/warrants/verify", { warrant });
    return data;
  }

  async function complete(
    actionId: string,
    payload: {
      warrant: string;
      outcome: "succeeded" | "failed" | "unknown";
      providerRef?: string;
      errorCode?: string;
      summary?: string;
    },
  ): Promise<CompleteResponse> {
    const { data } = await request<CompleteResponse>(
      "POST",
      `/v1/actions/${encodeURIComponent(actionId)}/complete`,
      payload,
    );
    return data;
  }

  async function listReceipts(actionId?: string): Promise<{
    receipts: ReceiptRecord[];
    verification: ChainVerificationResult;
  }> {
    const qs = actionId ? `?actionId=${encodeURIComponent(actionId)}` : "";
    const { data } = await request<{
      receipts: ReceiptRecord[];
      verification: ChainVerificationResult;
    }>("GET", `/v1/receipts${qs}`);
    return data;
  }

  /**
   * 5-line hook-in governance wrapper for any app, script, Commerce/Helpdesk write, or agent tool:
   * 1. Proposes the action idempotently.
   * 2. If `denied`, throws `ActionLedgerRefusalError`.
   * 3. If `pending_approval`, optionally waits/polls up to `waitForApprovalMs` (or returns `pending_approval` cleanly).
   * 4. Re-verifies warrant pre-flight (catches instant kill switch!), invokes your handler `fn(warrant)`,
   *    and atomically reports `succeeded`, `failed`, or `unknown` so every execution leaves a verified receipt.
   */
  async function govern<T>(
    spec: ProposeActionInput,
    fn: (warrant: WarrantHandle) => Promise<T>,
    govOpts: GovernOptions = {},
  ): Promise<GovernResult<T>> {
    const proposed = await propose(spec, govOpts.idempotencyKey ?? randomUUID());
    let action = proposed.action;
    let warrant = proposed.warrant;

    if (action.status === "denied") {
      throw new ActionLedgerRefusalError(403, {
        code: action.policyReason,
        message: `Action '${action.action}' denied by Action Ledger (${action.policyReason}).`,
        retryable: false,
        next_action: "Check org policy or active kill switches.",
      });
    }

    if (action.status === "pending_approval") {
      await govOpts.onPendingApproval?.(action);
      const waitMs = govOpts.waitForApprovalMs ?? 0;
      if (waitMs <= 0) {
        return { status: "pending_approval", action, approvalUrl: action.approvalUrl };
      }
      const deadline = Date.now() + waitMs;
      const pollMs = Math.max(govOpts.pollIntervalMs ?? 1_500, 100);
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        const latest = await getAction(action.id);
        action = latest.action;
        warrant = latest.warrant;
        if (action.status === "approved" && warrant) break;
        if (action.status === "denied" || action.status === "expired") {
          throw new ActionLedgerRefusalError(403, {
            code: `action_${action.status}`,
            message: `Action '${action.action}' was ${action.status}.`,
            retryable: false,
            next_action: "Do not execute; inspect decision feedback in Cockpit.",
          });
        }
      }
      if (!warrant) {
        return { status: "pending_approval", action, approvalUrl: action.approvalUrl };
      }
    }

    if (!warrant) {
      throw new ActionLedgerRefusalError(409, {
        code: "warrant_unavailable",
        message: "Approved action has no active warrant (possibly blocked by kill switch).",
        retryable: false,
        next_action: "Check active kill switches or action state.",
      });
    }

    // Pre-flight check right before side effect (catches late kill switches)
    await verifyWarrant(warrant);

    let result: T;
    try {
      result = await fn({
        token: warrant,
        actionId: action.id,
        payloadSha256: action.payloadSha256,
      });
    } catch (err) {
      const errorCode = err instanceof Error ? err.name : "execution_error";
      const isAmbiguous =
        err instanceof Error && /timeout|abort|network|econnreset|socket/i.test(err.message);
      await complete(action.id, {
        warrant,
        outcome: isAmbiguous ? "unknown" : "failed",
        errorCode,
        summary: err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400),
      });
      throw err;
    }

    const providerRef = govOpts.providerRefOf?.(result);
    const completed = await complete(action.id, {
      warrant,
      outcome: "succeeded",
      ...(providerRef ? { providerRef } : {}),
    });

    return {
      status: "succeeded",
      result,
      action: completed.action,
      receipt: completed.receipt,
    };
  }

  return {
    preview,
    propose,
    getAction,
    verifyWarrant,
    complete,
    listReceipts,
    govern,
  };
}

export type ActionLedgerClient = ReturnType<typeof createActionLedger>;
