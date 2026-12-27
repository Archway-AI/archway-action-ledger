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

function firstString(...values: unknown[]) {
  return values.find((value) => typeof value === "string");
}

function objectInput(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function textField(value: unknown, limit: number) {
  return firstString(value)?.trim().slice(0, limit) || undefined;
}

export function parseHookPayload(
  rawStdin: string,
  opts: { readonly harness?: HookHarness; readonly includeReadOnly?: boolean } = {},
): NormalizedHookEvent {
  const harness = opts.harness ?? "claude-code";
  const parsed = (rawStdin.trim() ? JSON.parse(rawStdin) : {}) as Record<string, unknown>;
  const toolName =
    firstString(parsed["tool_name"], parsed["toolName"], parsed["action"]) ?? "unknown_tool";
  const rawInput = objectInput(parsed["tool_input"]) ?? objectInput(parsed["input"]) ?? {};
  const cwd = firstString(parsed["cwd"]);
  const sessionId = firstString(parsed["session_id"], parsed["runId"]);
  const ignored = !opts.includeReadOnly && DEFAULT_IGNORED_HOOK_TOOLS.has(toolName);
  const action =
    typeof parsed["action"] === "string" && ACTION_NAME_RE.test(parsed["action"])
      ? parsed["action"]
      : normalizeHookActionName(harness, toolName);
  const target = textField(parsed["target"], 256) ?? inferTarget(toolName, rawInput, cwd);
  const rationale = textField(parsed["rationale"], 2000) ?? textField(rawInput["description"], 500);
  const summary = textField(parsed["summary"], 280) ?? `${toolName} on ${target}`.slice(0, 280);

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

function buildHookSpec(evt: NormalizedHookEvent) {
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
  const proposed = await ledger.propose(buildHookSpec(evt));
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
  const preview = await ledger.preview(buildHookSpec(evt));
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
      ...buildHookSpec(evt),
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
  const command = "npx -y @archwayai/action-ledger hook";
  const context = `${command} context --limit 3 --fail-open`;
  const pre = `${command} pre --harness ${target}`;
  const post = `${command} post --harness ${target} --fail-open`;
  const matcher = "Bash|Write|Edit|mcp__.*";
  const hooks =
    target === "claude-code"
      ? {
          SessionStart: commandHook(context),
          PreToolUse: commandHook(pre, matcher),
          PostToolUse: commandHook(post, matcher),
        }
      : { session_start: context, pre_tool: pre, post_tool: post };
  return JSON.stringify({ hooks }, null, 2);
}

function commandHook(command: string, matcher?: string) {
  return [{ matcher, hooks: [{ type: "command", command, timeout: 5 }] }];
}
