import { prepareToolAction } from "./tool-action.ts";
import type { ActionLedgerClient, WrapOptions, GovernOptions } from "./client.ts";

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

export interface GovernedToolOptions<TInput> extends Omit<
  WrapOptions<TInput, unknown>,
  "failOpen"
> {
  readonly ledger: ActionLedgerClient;
  readonly expiresInSeconds?: number;
  readonly summary?: (input: TInput) => string;
}

type ToolSuccess<TOutput, Status extends "executed" | "recorded"> = {
  readonly governed: Status;
  readonly result: TOutput;
  readonly actionId: string;
  readonly receiptId: string;
  readonly receiptHash: string;
};

export type GovernedToolOutput<TOutput> =
  | ToolSuccess<TOutput, "executed">
  | ToolSuccess<TOutput, "recorded">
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
      const { proposal, observation, idempotencyKey } = prepareToolAction(opts, input);
      if (opts.mode === "observe") {
        const result = await tool.execute(input, execOptions);
        const providerRef = opts.providerRefOf?.(result);
        const rec = await opts.ledger.record(observation(providerRef), idempotencyKey);
        return {
          governed: "recorded",
          result,
          actionId: rec.action.id,
          receiptId: rec.receipt.id,
          receiptHash: rec.receipt.hash,
        };
      }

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
          ...proposal(),
          ...(opts.expiresInSeconds !== undefined
            ? { expiresInSeconds: opts.expiresInSeconds }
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
