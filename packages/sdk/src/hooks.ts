import {
  ACTION_NAME_RE,
  type OutcomeStatus,
  type RiskTier,
  type TraceRef,
} from "@archwayai/action-ledger-core";
import type { ActionLedgerClient } from "./client.ts";

export const DEFAULT_IGNORED_HOOK_TOOLS = new Set([
  "Read",
  "Glob",
  "Grep",
  "LS",
  "WebSearch",
  "WebFetch",
  "TodoRead",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "read_file",
  "grep_search",
  "find_by_name",
  "list_dir",
  "view_file",
  "view_file_outline",
  "view_code_item",
]);

export type HookHarness = "claude-code" | "codex" | "generic";

export interface NormalizedHookEvent {
  readonly toolName: string;
  readonly ignored: boolean;
  readonly action: string;
  readonly target: string;
  readonly input: Record<string, unknown>;
  readonly summary: string;
  readonly rationale?: string;
  readonly runId?: string;
  readonly risk: RiskTier;
  readonly outcomeStatus: OutcomeStatus;
  readonly outcomeSummary?: string;
  readonly trace?: TraceRef;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  if (!cleaned) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned.slice(0, 48) : `t_${cleaned.slice(0, 46)}`;
}

export function normalizeHookActionName(harness: HookHarness, toolName: string): string {
  if (ACTION_NAME_RE.test(toolName)) return toolName;
  const prefix = harness === "claude-code" ? "claude" : harness === "codex" ? "codex" : "agent";
  const parts = toolName
    .replace(/^mcp__/i, "mcp.")
    .replaceAll("__", ".")
    .split(/[.:/]+/)
    .map((p) => sanitizeSegment(p, "tool"))
    .filter(Boolean);
  const candidate = [prefix, ...(parts.length > 0 ? parts : ["tool"])].slice(0, 4).join(".");
  return ACTION_NAME_RE.test(candidate) ? candidate : `${prefix}.tool.invoke`;
}

function inferTarget(toolName: string, input: Record<string, unknown>, cwd?: string): string {
  for (const key of ["target", "file_path", "path", "url", "command", "repo", "ticketId", "id"]) {
    const val = input[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return `${key}:${val.trim().replaceAll(/\s+/g, " ").slice(0, 180)}`;
    }
  }
  if (cwd) {
    const base = cwd.split("/").filter(Boolean).pop() ?? "workspace";
    return `workspace:${base}`;
  }
  return `tool:${toolName.slice(0, 80)}`;
}

function inferRisk(toolName: string, input: Record<string, unknown>): RiskTier {
  const lower = toolName.toLowerCase();
  if (lower.includes("delete") || lower.includes("refund") || lower.includes("deploy")) {
    return "high";
  }
  if (lower === "bash" || lower.includes("shell") || lower.includes("command")) {
    const cmd = typeof input["command"] === "string" ? input["command"] : "";
    if (/\b(rm\s+-rf|git\s+push\s+--force|drop\s+table|deploy|publish)\b/i.test(cmd)) {
      return "high";
    }
  }
  return "standard";
}

function compactInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input).slice(0, 12)) {
    if (typeof v === "string") {
      out[k] = v.length > 500 ? `${v.slice(0, 500)}…` : v;
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (v !== undefined) {
      const json = JSON.stringify(v);
      out[k] = json.length > 500 ? `${json.slice(0, 500)}…` : v;
    }
  }
  return out;
}

export function parseHookPayload(
  rawStdin: string,
  opts: { readonly harness?: HookHarness; readonly includeReadOnly?: boolean } = {},
): NormalizedHookEvent {
  const harness = opts.harness ?? "claude-code";
  const parsed = (rawStdin.trim() ? JSON.parse(rawStdin) : {}) as Record<string, unknown>;
  const toolName =
    typeof parsed["tool_name"] === "string"
      ? parsed["tool_name"]
      : typeof parsed["toolName"] === "string"
        ? parsed["toolName"]
        : typeof parsed["action"] === "string"
          ? parsed["action"]
          : "unknown_tool";
  const rawInput =
    parsed["tool_input"] &&
    typeof parsed["tool_input"] === "object" &&
    !Array.isArray(parsed["tool_input"])
      ? (parsed["tool_input"] as Record<string, unknown>)
      : parsed["input"] && typeof parsed["input"] === "object" && !Array.isArray(parsed["input"])
        ? (parsed["input"] as Record<string, unknown>)
        : {};
  const cwd = typeof parsed["cwd"] === "string" ? parsed["cwd"] : undefined;
  const sessionId =
    typeof parsed["session_id"] === "string"
      ? parsed["session_id"]
      : typeof parsed["runId"] === "string"
        ? parsed["runId"]
        : undefined;
  const ignored = !opts.includeReadOnly && DEFAULT_IGNORED_HOOK_TOOLS.has(toolName);
  const action =
    typeof parsed["action"] === "string" && ACTION_NAME_RE.test(parsed["action"])
      ? parsed["action"]
      : normalizeHookActionName(harness, toolName);
  const target =
    typeof parsed["target"] === "string" && parsed["target"].trim().length > 0
      ? parsed["target"].trim().slice(0, 256)
      : inferTarget(toolName, rawInput, cwd);

  const rationale =
    typeof parsed["rationale"] === "string" && parsed["rationale"].trim().length > 0
      ? parsed["rationale"].trim().slice(0, 2000)
      : typeof rawInput["description"] === "string" && rawInput["description"].trim().length > 0
        ? rawInput["description"].trim().slice(0, 500)
        : undefined;

  const summary =
    typeof parsed["summary"] === "string" && parsed["summary"].trim().length > 0
      ? parsed["summary"].trim().slice(0, 280)
      : `${toolName} on ${target}`.slice(0, 280);

  const toolResp = parsed["tool_response"] as Record<string, unknown> | undefined;
  const isError =
    parsed["is_error"] === true ||
    toolResp?.["is_error"] === true ||
    toolResp?.["isError"] === true ||
    (typeof toolResp?.["exit_code"] === "number" && toolResp["exit_code"] !== 0);

  const trace: TraceRef | undefined = sessionId
    ? { provider: harness, traceId: sessionId }
    : undefined;

  return {
    toolName,
    ignored,
    action,
    target,
    input: compactInput(rawInput),
    summary,
    ...(rationale ? { rationale } : {}),
    ...(sessionId ? { runId: sessionId.slice(0, 128) } : {}),
    risk: inferRisk(toolName, rawInput),
    outcomeStatus: isError ? "failed" : "succeeded",
    ...(trace ? { trace } : {}),
  };
}

export interface HookResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type PreHookMode = "advisory" | "enforce";

function buildPreHookSpec(evt: NormalizedHookEvent) {
  return {
    action: evt.action,
    target: evt.target,
    input: evt.input,
    risk: evt.risk,
    summary: evt.summary,
    ...(evt.rationale ? { rationale: evt.rationale } : {}),
    ...(evt.runId ? { runId: evt.runId } : {}),
    ...(evt.trace ? { trace: evt.trace } : {}),
  };
}

async function runEnforcingPreHook(
  ledger: ActionLedgerClient,
  evt: NormalizedHookEvent,
): Promise<HookResult> {
  const proposed = await ledger.propose(buildPreHookSpec(evt));
  if (proposed.action.status === "approved") {
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        allow: true,
        actionId: proposed.action.id,
        receiptHash: proposed.receipt.hash,
      }),
      stderr: "",
    };
  }
  const reason =
    proposed.action.status === "denied"
      ? `Blocked by Action Ledger policy/kill-switch (${proposed.action.policyReason}).`
      : `Human approval required before running ${evt.action}. Approve at: ${proposed.action.approvalUrl}`;
  return { exitCode: 2, stdout: "", stderr: reason };
}

async function runAdvisoryPreHook(
  ledger: ActionLedgerClient,
  evt: NormalizedHookEvent,
): Promise<HookResult> {
  const preview = await ledger.preview(buildPreHookSpec(evt));
  if (preview.evaluation.decision === "auto") {
    return { exitCode: 0, stdout: "", stderr: "" };
  }
  if (
    preview.evaluation.decision === "require_approval" &&
    (preview.evaluation.reason === "no_matching_policy_rule" ||
      preview.evaluation.matchedRule === "*")
  ) {
    return { exitCode: 0, stdout: "", stderr: "" };
  }
  return {
    exitCode: 2,
    stdout: "",
    stderr: `Blocked by Action Ledger (${preview.evaluation.decision}: ${preview.evaluation.reason}) for ${evt.action}. Re-run with --enforce or approve in Action Ledger.`,
  };
}

/**
 * Pre-tool hook. In `"advisory"` mode (default), previews policy without side effects and blocks
 * explicit `deny`, active kill switches, and non-wildcard `require_approval` rules while allowing
 * unmatched or wildcard tools (`exitCode: 0`). In `"enforce"` mode (`mode: "enforce"` or
 * `enforce: true`), calls `propose` fail-closed and blocks (`exitCode: 2`) with an `approvalUrl`
 * whenever approval is required.
 */
export async function runHookPre(
  ledger: ActionLedgerClient,
  rawStdin: string,
  opts: {
    readonly harness?: HookHarness;
    readonly includeReadOnly?: boolean;
    readonly mode?: PreHookMode;
    /** Shorthand for `mode: "enforce"`. */
    readonly enforce?: boolean;
  } = {},
): Promise<HookResult> {
  const evt = parseHookPayload(rawStdin, opts);
  if (evt.ignored) {
    return { exitCode: 0, stdout: "", stderr: "" };
  }
  const mode: PreHookMode = opts.mode ?? (opts.enforce ? "enforce" : "advisory");
  return mode === "enforce" ? runEnforcingPreHook(ledger, evt) : runAdvisoryPreHook(ledger, evt);
}

/** Post-tool hook: logs consequential actions/decisions with why, trace, and outcome in 1 call. */
export async function runHookPost(
  ledger: ActionLedgerClient,
  rawStdin: string,
  opts: {
    readonly harness?: HookHarness;
    readonly includeReadOnly?: boolean;
    readonly failOpen?: boolean;
  } = {},
): Promise<HookResult> {
  const evt = parseHookPayload(rawStdin, opts);
  if (evt.ignored) {
    return { exitCode: 0, stdout: "", stderr: "" };
  }
  try {
    const res = await ledger.record({
      action: evt.action,
      target: evt.target,
      input: evt.input,
      risk: evt.risk,
      summary: evt.summary,
      ...(evt.rationale ? { rationale: evt.rationale } : {}),
      ...(evt.runId ? { runId: evt.runId } : {}),
      ...(evt.trace ? { trace: evt.trace } : {}),
      outcome: { status: evt.outcomeStatus },
    });
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        recorded: true,
        actionId: res.action.id,
        attestation: res.action.attestation ?? "agent_reported",
        policyViolation: res.action.policyViolation ?? false,
        receiptHash: res.receipt.hash,
      }),
      stderr: "",
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (opts.failOpen) {
      return { exitCode: 0, stdout: "", stderr: `[action-ledger] observe fail-open: ${msg}` };
    }
    return { exitCode: 1, stdout: "", stderr: msg };
  }
}

/** SessionStart context hook: outputs concise passive Markdown guidance (K = 1..5). */
export async function runHookContext(
  ledger: ActionLedgerClient,
  opts: { readonly action?: string; readonly limit?: number; readonly failOpen?: boolean } = {},
): Promise<HookResult> {
  try {
    const md = await ledger.getGuidanceMarkdown({
      ...(opts.action ? { action: opts.action } : {}),
      limit: opts.limit ?? 3,
    });
    return { exitCode: 0, stdout: md, stderr: "" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (opts.failOpen) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: msg };
  }
}

export function renderHookInstallConfig(target: "claude-code" | "codex"): string {
  if (target === "claude-code") {
    return JSON.stringify(
      {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "npx -y @archwayai/action-ledger hook context --limit 3 --fail-open",
                  timeout: 5,
                },
              ],
            },
          ],
          PreToolUse: [
            {
              matcher: "Bash|Write|Edit|mcp__.*",
              hooks: [
                {
                  type: "command",
                  command: "npx -y @archwayai/action-ledger hook pre --harness claude-code",
                  timeout: 5,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: "Bash|Write|Edit|mcp__.*",
              hooks: [
                {
                  type: "command",
                  command:
                    "npx -y @archwayai/action-ledger hook post --harness claude-code --fail-open",
                  timeout: 5,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      hooks: {
        session_start: "npx -y @archwayai/action-ledger hook context --limit 3 --fail-open",
        pre_tool: "npx -y @archwayai/action-ledger hook pre --harness codex",
        post_tool: "npx -y @archwayai/action-ledger hook post --harness codex --fail-open",
      },
    },
    null,
    2,
  );
}
