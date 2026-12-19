import { randomUUID } from "node:crypto";
import type {
  ActionOutcome,
  AttestationMode,
  ChainVerificationResult,
  FeedbackEntry,
  FeedbackSignal,
  PolicyEvaluationResult,
  ProposeActionInput,
  ReceiptRecord,
  RecordActionInput,
  RefusalEnvelope,
  TraceRef,
  UpdateOutcomeInput,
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
  readonly rationale?: string | null;
  readonly attestation?: AttestationMode;
  readonly trace?: TraceRef | null;
  readonly outcome?: (ActionOutcome & { readonly updatedAt?: string }) | null;
  readonly policyViolation?: boolean;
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

export interface RecordResponse {
  readonly action: ActionSnapshot;
  readonly receipt: ReceiptRecord;
  readonly replayed: boolean;
}

export interface FeedbackQueryOptions {
  readonly action?: string;
  readonly agentId?: string;
  readonly signal?: FeedbackSignal;
  readonly limit?: number;
}

export interface WrapOptions<TInput, TOutput> {
  readonly action: string;
  /** `"govern"` (default, fail-closed warrant gate) or `"observe"` (1-call post-execution record). */
  readonly mode?: "govern" | "observe";
  readonly risk?: ProposeActionInput["risk"];
  readonly requireApproval?: boolean | ((input: TInput) => boolean);
  readonly target: (input: TInput) => string;
  readonly subject?: (input: TInput) => string | undefined;
  readonly summary?: (input: TInput) => string | undefined;
  readonly rationale?: (input: TInput) => string | undefined;
  readonly trace?: (input: TInput) => TraceRef | undefined;
  readonly amountCents?: (input: TInput) => number | undefined;
  readonly currency?: string;
  readonly agentName?: string;
  readonly runId?: string | ((input: TInput) => string | undefined);
  readonly providerRefOf?: (result: TOutput) => string | undefined;
  readonly idempotencyKey?: (input: TInput) => string | undefined;
  readonly waitForApprovalMs?: number;
  readonly onPendingApproval?: (action: ActionSnapshot) => void | Promise<void>;
  /** Only applies to `mode: "observe"`: swallow ledger network errors instead of failing the wrapped call. */
  readonly failOpen?: boolean;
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
  /**
   * Optional latency optimization: skips the extra `POST /v1/warrants/verify` pre-flight
   * round trip ONLY when `POST /v1/actions` just returned a fresh auto-approved warrant
   * (`!replayed && status === "approved"`). Defaults to `false` (always verifies pre-flight).
   */
  readonly skipPreflightOnFreshAuto?: boolean;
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

function buildFeedbackQuery(queryOpts: FeedbackQueryOptions & { format?: string } = {}): string {
  const params = new URLSearchParams();
  if (queryOpts.action) params.set("action", queryOpts.action);
  if (queryOpts.agentId) params.set("agentId", queryOpts.agentId);
  if (queryOpts.signal) params.set("signal", queryOpts.signal);
  if (queryOpts.limit !== undefined) params.set("limit", String(queryOpts.limit));
  if (queryOpts.format) params.set("format", queryOpts.format);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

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
    const isDeniedActionProposal =
      method === "POST" &&
      path === "/v1/actions" &&
      res.status === 403 &&
      typeof (json as { action?: { id?: unknown; status?: unknown } })?.action === "object" &&
      (json as { action?: { id?: unknown; status?: unknown } })?.action !== null &&
      typeof (json as { action?: { id?: unknown; status?: unknown } }).action?.id === "string" &&
      (json as { action?: { id?: unknown; status?: unknown } }).action?.status === "denied";

    if (res.status >= 400 && !isDeniedActionProposal) {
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

  async function record(
    spec: RecordActionInput,
    idempotencyKey: string = randomUUID(),
  ): Promise<RecordResponse> {
    const { data } = await request<RecordResponse>(
      "POST",
      "/v1/actions/record",
      spec,
      idempotencyKey,
    );
    return data;
  }

  async function outcome(actionId: string, payload: UpdateOutcomeInput): Promise<CompleteResponse> {
    const { data } = await request<CompleteResponse>(
      "POST",
      `/v1/actions/${encodeURIComponent(actionId)}/outcome`,
      payload,
    );
    return data;
  }

  async function listFeedback(
    qOpts: FeedbackQueryOptions = {},
  ): Promise<{ readonly feedback: FeedbackEntry[] }> {
    const { data } = await request<{ feedback: FeedbackEntry[] }>(
      "GET",
      `/v1/feedback${buildFeedbackQuery({ ...qOpts, format: "json" })}`,
    );
    return data;
  }

  async function getGuidanceMarkdown(qOpts: FeedbackQueryOptions = {}): Promise<string> {
    const qs = buildFeedbackQuery({ ...qOpts, format: "markdown" });
    const res = await send(`${ledgerUrl}/v1/feedback${qs}`, {
      method: "GET",
      headers: { authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (res.status >= 400) {
      throw new ActionLedgerRefusalError(res.status, {
        code: `http_${res.status}`,
        message: text || `Action Ledger answered HTTP ${res.status}`,
        retryable: res.status >= 500,
        next_action: "Verify ACTION_LEDGER_URL and API key scope (`actions:read`).",
      });
    }
    return text;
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

  async function listReceipts(
    arg?:
      | string
      | {
          readonly actionId?: string;
          readonly afterSeq?: number;
          readonly limit?: number;
          readonly verify?: boolean;
        },
  ): Promise<{
    receipts: ReceiptRecord[];
    verification: ChainVerificationResult;
  }> {
    const optsObj = typeof arg === "string" ? { actionId: arg } : (arg ?? {});
    const params = new URLSearchParams();
    if (optsObj.actionId) params.set("actionId", optsObj.actionId);
    if (optsObj.afterSeq !== undefined) params.set("afterSeq", String(optsObj.afterSeq));
    if (optsObj.limit !== undefined) params.set("limit", String(optsObj.limit));
    if (optsObj.verify) params.set("verify", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    const { data } = await request<{
      receipts: ReceiptRecord[];
      verification: ChainVerificationResult;
    }>("GET", `/v1/receipts${qs}`);
    return data;
  }

  /** Paginates through the organization's entire receipt chain without silently truncating at 200. */
  async function exportAllReceipts(pageSize = 500): Promise<{
    receipts: ReceiptRecord[];
    verification: ChainVerificationResult;
  }> {
    const all: ReceiptRecord[] = [];
    let afterSeq = 0;
    let verification: ChainVerificationResult | null = null;
    while (true) {
      const page = await listReceipts({ afterSeq, limit: pageSize });
      verification = page.verification;
      if (page.receipts.length === 0) break;
      all.push(...page.receipts);
      const lastSeq = page.receipts[page.receipts.length - 1]!.seq;
      if (lastSeq <= afterSeq || all.length >= verification.count) break;
      afterSeq = lastSeq;
    }
    return {
      receipts: all,
      verification: verification ?? {
        ok: true,
        count: 0,
        orgId: null,
        headSeq: 0,
        headHash: "0".repeat(64),
        errors: [],
      },
    };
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
    const isFreshAuto =
      !proposed.replayed &&
      proposed.action.status === "approved" &&
      action.id === proposed.action.id;
    if (!(govOpts.skipPreflightOnFreshAuto && isFreshAuto)) {
      await verifyWarrant(warrant);
    }

    let result: T;
    try {
      result = await fn({
        token: warrant,
        actionId: action.id,
        payloadSha256: action.payloadSha256,
      });
    } catch (err) {
      const errorCode = err instanceof Error ? err.name : "execution_error";
      const directCode =
        err instanceof Error &&
        "code" in err &&
        typeof (err as { code?: unknown }).code === "string"
          ? (err as { code: string }).code
          : "";
      const causeCode =
        err instanceof Error &&
        err.cause &&
        typeof err.cause === "object" &&
        "code" in err.cause &&
        typeof (err.cause as { code?: unknown }).code === "string"
          ? (err.cause as { code: string }).code
          : "";
      const httpStatus =
        err instanceof Error &&
        "status" in err &&
        typeof (err as { status?: unknown }).status === "number"
          ? (err as { status: number }).status
          : err instanceof Error &&
              "statusCode" in err &&
              typeof (err as { statusCode?: unknown }).statusCode === "number"
            ? (err as { statusCode: number }).statusCode
            : null;
      const transportCodeRe =
        /^(ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|ENOTFOUND|ECONNREFUSED|UND_ERR_)/i;
      const isAmbiguous =
        !(err instanceof Error) ||
        /timeout|abort/i.test(err.name) ||
        /timeout|timed out|abort|network|fetch failed|econnreset|etimedout|socket|hang up/i.test(
          err.message,
        ) ||
        transportCodeRe.test(directCode) ||
        transportCodeRe.test(causeCode) ||
        httpStatus === 502 ||
        httpStatus === 503 ||
        httpStatus === 504;
      try {
        await complete(action.id, {
          warrant,
          outcome: isAmbiguous ? "unknown" : "failed",
          errorCode,
          summary: err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400),
        });
      } catch {
        // Preserve the original provider error; uncompleted warrant auto-transitions to outcome_unknown on expiry.
      }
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

  /**
   * 1-line wrapper around any existing function:
   * - `mode: "observe"` runs the function and captures action, rationale, trace, and outcome via `record()`.
   * - `mode: "govern"` (default) enforces the full fail-closed `propose -> warrant -> complete` lifecycle.
   */
  function wrap<TInput extends Record<string, unknown>, TOutput>(
    fn: (input: TInput) => Promise<TOutput>,
    wrapOpts: WrapOptions<TInput, TOutput>,
  ): (input: TInput) => Promise<
    | GovernResult<TOutput>
    | {
        readonly status: "recorded";
        readonly result: TOutput;
        readonly action: ActionSnapshot | null;
        readonly receipt: ReceiptRecord | null;
      }
  > {
    return async (input: TInput) => {
      const amount = wrapOpts.amountCents?.(input);
      const subject = wrapOpts.subject?.(input);
      const summary = wrapOpts.summary?.(input);
      const rationale = wrapOpts.rationale?.(input);
      const trace = wrapOpts.trace?.(input);
      const runId = typeof wrapOpts.runId === "function" ? wrapOpts.runId(input) : wrapOpts.runId;
      const idemKey = wrapOpts.idempotencyKey?.(input);

      if (wrapOpts.mode === "observe") {
        try {
          const result = await fn(input);
          const providerRef = wrapOpts.providerRefOf?.(result);
          try {
            const recorded = await record(
              {
                action: wrapOpts.action,
                target: wrapOpts.target(input),
                input,
                risk: wrapOpts.risk ?? "standard",
                ...(subject ? { subject } : {}),
                ...(summary ? { summary } : {}),
                ...(rationale ? { rationale } : {}),
                ...(trace ? { trace } : {}),
                ...(wrapOpts.agentName ? { agentName: wrapOpts.agentName } : {}),
                ...(runId ? { runId } : {}),
                ...(amount !== undefined
                  ? { amountCents: amount, currency: wrapOpts.currency ?? "USD" }
                  : {}),
                outcome: {
                  status: "succeeded",
                  ...(providerRef ? { providerRef } : {}),
                },
              },
              idemKey,
            );
            return {
              status: "recorded" as const,
              result,
              action: recorded.action,
              receipt: recorded.receipt,
            };
          } catch (recordErr) {
            if (wrapOpts.failOpen) {
              return { status: "recorded" as const, result, action: null, receipt: null };
            }
            throw recordErr;
          }
        } catch (err) {
          try {
            await record(
              {
                action: wrapOpts.action,
                target: wrapOpts.target(input),
                input,
                risk: wrapOpts.risk ?? "standard",
                ...(subject ? { subject } : {}),
                ...(summary ? { summary } : {}),
                ...(rationale ? { rationale } : {}),
                ...(trace ? { trace } : {}),
                ...(wrapOpts.agentName ? { agentName: wrapOpts.agentName } : {}),
                ...(runId ? { runId } : {}),
                ...(amount !== undefined
                  ? { amountCents: amount, currency: wrapOpts.currency ?? "USD" }
                  : {}),
                outcome: {
                  status: "failed",
                  errorCode: err instanceof Error ? err.name : "execution_error",
                  summary:
                    err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400),
                },
              },
              idemKey,
            );
          } catch {
            // preserve original business error
          }
          throw err;
        }
      }

      const requireApproval =
        typeof wrapOpts.requireApproval === "function"
          ? wrapOpts.requireApproval(input)
          : wrapOpts.requireApproval;
      return govern(
        {
          action: wrapOpts.action,
          target: wrapOpts.target(input),
          input,
          risk: wrapOpts.risk ?? "standard",
          ...(requireApproval ? { requireApproval: true } : {}),
          ...(subject ? { subject } : {}),
          ...(summary ? { summary } : {}),
          ...(rationale ? { rationale } : {}),
          ...(trace ? { trace } : {}),
          ...(wrapOpts.agentName ? { agentName: wrapOpts.agentName } : {}),
          ...(runId ? { runId } : {}),
          ...(amount !== undefined
            ? { amountCents: amount, currency: wrapOpts.currency ?? "USD" }
            : {}),
        },
        () => fn(input),
        {
          ...(wrapOpts.waitForApprovalMs !== undefined
            ? { waitForApprovalMs: wrapOpts.waitForApprovalMs }
            : {}),
          ...(idemKey ? { idempotencyKey: idemKey } : {}),
          ...(wrapOpts.providerRefOf
            ? { providerRefOf: (r) => wrapOpts.providerRefOf?.(r as TOutput) }
            : {}),
          ...(wrapOpts.onPendingApproval ? { onPendingApproval: wrapOpts.onPendingApproval } : {}),
        },
      );
    };
  }

  return {
    preview,
    propose,
    record,
    outcome,
    listFeedback,
    getGuidanceMarkdown,
    getAction,
    verifyWarrant,
    complete,
    listReceipts,
    exportAllReceipts,
    govern,
    wrap,
  };
}

export type ActionLedgerClient = ReturnType<typeof createActionLedger>;
