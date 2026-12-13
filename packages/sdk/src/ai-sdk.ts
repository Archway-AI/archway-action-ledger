import type { RiskTier } from "@archwayai/action-ledger-core";
import type { ActionLedgerClient, ActionSnapshot, GovernOptions } from "./client.ts";

/**
 * 1-line wrapper for Vercel AI SDK & Vercel `eve` agent tools (`governedTool`).
 *
 * Compatible with any AI SDK v4/v5/v6 or `eve` tool shape (`{ description, inputSchema|parameters, execute }`)
 * without taking a hard runtime dependency on `ai` or `eve`.
 */
export interface ToolLike<TInput, TOutput> {
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly parameters?: unknown;
  execute(input: TInput, options?: unknown): Promise<TOutput>;
}

export interface GovernedToolOptions<TInput> {
  readonly ledger: ActionLedgerClient;
  readonly action: string;
  readonly risk?: RiskTier;
  readonly requireApproval?: boolean | ((input: TInput) => boolean);
  readonly agentName?: string;
  readonly runId?: string | ((input: TInput) => string | undefined);
  readonly expiresInSeconds?: number;
  readonly idempotencyKey?: (input: TInput) => string | undefined;
  readonly target: (input: TInput) => string;
  readonly subject?: (input: TInput) => string | undefined;
  readonly summary?: (input: TInput) => string;
  readonly amountCents?: (input: TInput) => number | undefined;
  readonly currency?: string;
  readonly providerRefOf?: (result: unknown) => string | undefined;
  readonly onPendingApproval?: (action: ActionSnapshot) => void | Promise<void>;
  /** Optional sync wait window (default 0: returns structured pending_approval object for durable pause/resume). */
  readonly waitForApprovalMs?: number;
}

export type GovernedToolOutput<TOutput> =
  | {
      readonly governed: "executed";
      readonly result: TOutput;
      readonly actionId: string;
      readonly receiptId: string;
      readonly receiptHash: string;
    }
  | {
      readonly governed: "pending_approval";
      readonly actionId: string;
      readonly approvalUrl: string;
      readonly next_action: string;
    };

export function governedTool<TInput extends Record<string, unknown>, TOutput>(
  tool: ToolLike<TInput, TOutput>,
  opts: GovernedToolOptions<TInput>,
): Omit<ToolLike<TInput, TOutput>, "execute"> & {
  execute(input: TInput, execOptions?: unknown): Promise<GovernedToolOutput<TOutput>>;
} {
  return {
    ...tool,
    async execute(input: TInput, execOptions?: unknown): Promise<GovernedToolOutput<TOutput>> {
      const amount = opts.amountCents?.(input);
      const subject = opts.subject?.(input);
      const summary = opts.summary?.(input);
      const runId = typeof opts.runId === "function" ? opts.runId(input) : opts.runId;
      const requireApproval =
        typeof opts.requireApproval === "function"
          ? opts.requireApproval(input)
          : opts.requireApproval;
      const idempotencyKey = opts.idempotencyKey?.(input);
      const govOpts: GovernOptions = {
        ...(opts.waitForApprovalMs !== undefined
          ? { waitForApprovalMs: opts.waitForApprovalMs }
          : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(opts.providerRefOf ? { providerRefOf: opts.providerRefOf } : {}),
        ...(opts.onPendingApproval ? { onPendingApproval: opts.onPendingApproval } : {}),
      };
      const out = await opts.ledger.govern(
        {
          action: opts.action,
          target: opts.target(input),
          input,
          risk: opts.risk ?? "standard",
          ...(requireApproval ? { requireApproval: true } : {}),
          ...(subject ? { subject } : {}),
          ...(summary ? { summary } : {}),
          ...(opts.agentName ? { agentName: opts.agentName } : {}),
          ...(runId ? { runId } : {}),
          ...(opts.expiresInSeconds !== undefined
            ? { expiresInSeconds: opts.expiresInSeconds }
            : {}),
          ...(amount !== undefined
            ? { amountCents: amount, currency: opts.currency ?? "USD" }
            : {}),
        },
        () => tool.execute(input, execOptions),
        govOpts,
      );

      if (out.status === "pending_approval") {
        return {
          governed: "pending_approval",
          actionId: out.action.id,
          approvalUrl: out.approvalUrl,
          next_action: `Pause and ask a human to approve at ${out.approvalUrl} (or in Slack). Agents cannot self-approve.`,
        };
      }

      return {
        governed: "executed",
        result: out.result,
        actionId: out.action.id,
        receiptId: out.receipt.id,
        receiptHash: out.receipt.hash,
      };
    },
  };
}
