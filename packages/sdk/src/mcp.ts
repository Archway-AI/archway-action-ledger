import {
  ProposeActionInputSchema,
  RecordActionInputSchema,
  UpdateOutcomeInputSchema,
  verifyReceiptChain,
  verifyReceiptRecord,
  type FeedbackSignal,
} from "@archwayai/action-ledger-core";
import type { ActionLedgerClient } from "./client.ts";

/**
 * Stateless MCP JSON-RPC 2.0 handler for Archway Action Ledger (supports 2024-11-05 & 2025-06-18+).
 *
 * Exposes strictly agent-safe tools:
 * - `action_ledger_propose`
 * - `action_ledger_record`
 * - `action_ledger_status`
 * - `action_ledger_complete`
 * - `action_ledger_outcome`
 * - `action_ledger_feedback` (read-only human direction/reinforcement context)
 * - `action_ledger_receipts`
 *
 * Hard invariant: agents NEVER receive an approve/decide/write-feedback tool over MCP.
 */

export const MCP_TOOLS = [
  {
    name: "action_ledger_propose",
    description:
      "Propose a governed action to Archway Action Ledger. Returns an execution warrant if policy auto-allows, or an approvalUrl if a human must approve in Slack/Cockpit.",
    inputSchema: {
      type: "object",
      required: ["action", "target", "input"],
      properties: {
        action: { type: "string", description: "Dot-namespaced action (e.g. gorgias.note.add)" },
        target: { type: "string", description: "Target entity ref (e.g. ticket:42)" },
        input: { type: "object", description: "Action arguments (canonically hashed)" },
        subject: { type: "string", description: "Optional customer/subject ID (hashed PII-free)" },
        risk: { type: "string", enum: ["low", "standard", "high", "critical"] },
        requireApproval: { type: "boolean" },
        amountCents: { type: "integer" },
        currency: { type: "string" },
        summary: { type: "string" },
        rationale: { type: "string", description: "Why this action is being proposed" },
        runId: { type: "string" },
        trace: {
          type: "object",
          description: "Optional external trace pointer { provider, traceId, spanId, url }",
        },
        expiresInSeconds: { type: "integer" },
      },
    },
  },
  {
    name: "action_ledger_record",
    description:
      "Record a pre-approved or observed agent action/decision with why, context, trace pointer, and outcome in one call.",
    inputSchema: {
      type: "object",
      required: ["action", "target", "input"],
      properties: {
        action: { type: "string", description: "Dot-namespaced action (e.g. gorgias.reply.send)" },
        target: { type: "string", description: "Target entity ref (e.g. ticket:42)" },
        input: { type: "object", description: "Action arguments (canonically hashed)" },
        subject: { type: "string" },
        risk: { type: "string", enum: ["low", "standard", "high", "critical"] },
        amountCents: { type: "integer" },
        currency: { type: "string" },
        summary: { type: "string" },
        rationale: { type: "string", description: "Why the agent took this action" },
        runId: { type: "string" },
        trace: { type: "object" },
        outcome: { type: "object", description: "{ status, summary?, providerRef?, metrics? }" },
      },
    },
  },
  {
    name: "action_ledger_status",
    description: "Check an action's approval status, warrant (once approved), and receipts.",
    inputSchema: {
      type: "object",
      required: ["actionId"],
      properties: { actionId: { type: "string" } },
    },
  },
  {
    name: "action_ledger_complete",
    description: "Consume a single-use execution warrant and seal the outcome receipt.",
    inputSchema: {
      type: "object",
      required: ["actionId", "warrant", "outcome"],
      properties: {
        actionId: { type: "string" },
        warrant: { type: "string" },
        outcome: { type: "string", enum: ["succeeded", "failed", "unknown"] },
        providerRef: { type: "string" },
        errorCode: { type: "string" },
        summary: { type: "string" },
      },
    },
  },
  {
    name: "action_ledger_outcome",
    description:
      "Attach or update a delayed real-world outcome and trace pointer on an existing action.",
    inputSchema: {
      type: "object",
      required: ["actionId", "status"],
      properties: {
        actionId: { type: "string" },
        status: {
          type: "string",
          enum: ["succeeded", "failed", "unknown", "positive", "neutral", "negative", "reverted"],
        },
        summary: { type: "string" },
        providerRef: { type: "string" },
        errorCode: { type: "string" },
        metrics: { type: "object" },
        trace: { type: "object" },
      },
    },
  },
  {
    name: "action_ledger_feedback",
    description:
      "Read recent human direction, corrections, and reinforcements for an action pattern (passive guidance).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", description: "Exact action or prefix glob (e.g. gorgias.*)" },
        signal: { type: "string", enum: ["reinforce", "direct", "correct"] },
        limit: { type: "integer", description: "Number of recent items (recommended 1..5)" },
        format: { type: "string", enum: ["markdown", "json"] },
      },
    },
  },
  {
    name: "action_ledger_receipts",
    description: "Fetch and cryptographically verify the organization's hash-chained receipt log.",
    inputSchema: {
      type: "object",
      properties: { actionId: { type: "string" } },
    },
  },
] as const;

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export async function handleMcpRequest(ledger: ActionLedgerClient, req: JsonRpcRequest) {
  if (req.method.startsWith("notifications/")) {
    return null;
  }
  const id = req.id ?? null;
  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (req.method === "initialize") {
    const requestedVersion =
      typeof req.params?.["protocolVersion"] === "string"
        ? req.params["protocolVersion"]
        : "2025-06-18";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "archway-action-ledger", version: "0.2.1" },
      },
    };
  }
  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }
  if (req.method === "tools/call") {
    const name = String(req.params?.["name"] ?? "");
    const args = (req.params?.["arguments"] ?? {}) as Record<string, unknown>;
    try {
      let data: unknown;
      if (name === "action_ledger_propose") {
        const parsed = ProposeActionInputSchema.parse(args);
        data = await ledger.propose(parsed);
      } else if (name === "action_ledger_record") {
        const parsed = RecordActionInputSchema.parse(args);
        data = await ledger.record(parsed);
      } else if (name === "action_ledger_status") {
        data = await ledger.getAction(String(args["actionId"] ?? ""));
      } else if (name === "action_ledger_complete") {
        data = await ledger.complete(String(args["actionId"] ?? ""), {
          warrant: String(args["warrant"] ?? ""),
          outcome: String(args["outcome"] ?? "unknown") as "succeeded" | "failed" | "unknown",
          ...(args["providerRef"] ? { providerRef: String(args["providerRef"]) } : {}),
          ...(args["errorCode"] ? { errorCode: String(args["errorCode"]) } : {}),
          ...(args["summary"] ? { summary: String(args["summary"]) } : {}),
        });
      } else if (name === "action_ledger_outcome") {
        const actionId = String(args["actionId"] ?? "");
        const { actionId: _ignored, ...rest } = args;
        const parsed = UpdateOutcomeInputSchema.parse(rest);
        data = await ledger.outcome(actionId, parsed);
      } else if (name === "action_ledger_feedback") {
        const fmt = String(args["format"] ?? "markdown");
        const q = {
          ...(args["action"] ? { action: String(args["action"]) } : {}),
          ...(args["signal"] ? { signal: String(args["signal"]) as FeedbackSignal } : {}),
          limit: typeof args["limit"] === "number" ? args["limit"] : 5,
        };
        if (fmt === "json") {
          data = await ledger.listFeedback(q);
        } else {
          const md = await ledger.getGuidanceMarkdown(q);
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: md }] },
          };
        }
      } else if (name === "action_ledger_receipts") {
        const actionId = args["actionId"] ? String(args["actionId"]) : undefined;
        if (actionId) {
          const res = await ledger.listReceipts(actionId);
          const offlineVerified = res.receipts.every((r) => verifyReceiptRecord(r).ok);
          data = { ...res, offlineVerified };
        } else {
          const res = await ledger.exportAllReceipts();
          const chain = verifyReceiptChain(res.receipts);
          const offlineVerified =
            chain.ok &&
            res.receipts.length === res.verification.count &&
            chain.headHash === res.verification.headHash;
          data = { ...res, offlineVerified };
        }
      } else {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${name}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unsupported MCP method: ${req.method}` },
  };
}
