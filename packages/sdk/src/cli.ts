#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  verifyReceiptChain,
  verifyReceiptRecord,
  type FeedbackSignal,
  type OutcomeStatus,
  type ReceiptRecord,
} from "@archwayai/action-ledger-core";
import { createActionLedger } from "./client.ts";
import {
  renderHookInstallConfig,
  runHookContext,
  runHookPost,
  runHookPre,
  type HookHarness,
} from "./hooks.ts";
import { handleMcpRequest, type JsonRpcRequest } from "./mcp.ts";

function flagValue(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0) return undefined;
  const val = args[idx + 1];
  return val && !val.startsWith("--") ? val : undefined;
}

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function printUsage(): void {
  console.log(`action-ledger (Archway Action Ledger CLI)

Usage:
  action-ledger hook install <claude-code|codex>   Print drop-in hook JSON for your agent CLI
  action-ledger hook pre [--harness ...] [--enforce]  Evaluate policy on stdin tool hook (exit 0/2)
  action-ledger hook post [--harness ...] [--fail-open] [--all]  Record stdin tool hook in 1 call
  action-ledger hook context [--action ...] [--limit 3] [--fail-open]  Print passive guidance MD
  action-ledger record --action <name> --target <ref> [--summary ...] [--rationale ...] [--outcome ...]
  action-ledger feedback [--action ...] [--format json|markdown|jsonl] [--limit 5]
  action-ledger verify-receipt <file.json>         Verify a receipt bundle completely offline
  action-ledger status <actionId>                  Fetch action state
  action-ledger receipts [--action <id>]           Fetch & verify receipt chain
  action-ledger mcp                                Run agent-safe JSON-RPC 2.0 MCP server over stdio
  action-ledger dev                                Show quickstart commands
`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    printUsage();
    return;
  }

  if (cmd === "verify-receipt") {
    const file = rest[0];
    if (!file) {
      console.error("Usage: action-ledger verify-receipt <receipts.json>");
      process.exit(2);
    }
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const list = Array.isArray(raw)
      ? (raw as ReceiptRecord[])
      : raw && typeof raw === "object" && Array.isArray((raw as { receipts?: unknown }).receipts)
        ? (raw as { receipts: ReceiptRecord[] }).receipts
        : null;
    if (!list) {
      console.error("Invalid receipt bundle JSON: expected an array or { receipts: [...] }.");
      process.exit(2);
    }
    const result = verifyReceiptChain(list);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(1);
    return;
  }

  if (cmd === "dev") {
    console.log(`Archway Action Ledger Local Quickstart (<60s):
  1. Start Postgres + seeded demo:  docker compose up -d postgres && pnpm dev:demo
  2. Start Cockpit UI:              pnpm --filter @archwayai/action-ledger-cockpit dev
  3. Run Vercel eve demo:           ACTION_LEDGER_URL=http://localhost:4100 ACTION_LEDGER_API_KEY=<key> node examples/vercel-eve-agent/demo.ts`);
    return;
  }

  if (cmd === "hook" && rest[0] === "install") {
    const target = rest[1] === "codex" ? "codex" : "claude-code";
    console.log(renderHookInstallConfig(target));
    return;
  }

  const url = process.env["ACTION_LEDGER_URL"];
  const apiKey = process.env["ACTION_LEDGER_API_KEY"];
  if (!url || !apiKey) {
    if (cmd === "hook" && rest.includes("--fail-open")) {
      return;
    }
    console.error("Set ACTION_LEDGER_URL and ACTION_LEDGER_API_KEY environment variables.");
    process.exit(2);
  }
  const ledger = createActionLedger({
    url,
    apiKey,
    timeoutMs: cmd === "hook" ? 4_000 : 15_000,
  });

  if (cmd === "hook") {
    const sub = rest[0];
    const harness = (flagValue(rest, "--harness") ?? "claude-code") as HookHarness;
    const includeReadOnly = rest.includes("--all");
    const failOpen = rest.includes("--fail-open");
    if (sub === "context") {
      const action = flagValue(rest, "--action");
      const limitRaw = flagValue(rest, "--limit");
      const out = await runHookContext(ledger, {
        ...(action ? { action } : {}),
        ...(limitRaw ? { limit: Number.parseInt(limitRaw, 10) } : {}),
        failOpen,
      });
      if (out.stdout) process.stdout.write(out.stdout);
      if (out.stderr) process.stderr.write(`${out.stderr}\n`);
      if (out.exitCode !== 0) process.exit(out.exitCode);
      return;
    }
    if (sub === "pre" || sub === "post") {
      const stdinText = await readStdinAll();
      const out =
        sub === "pre"
          ? await runHookPre(ledger, stdinText, {
              harness,
              includeReadOnly,
              mode: rest.includes("--enforce") ? "enforce" : "advisory",
            })
          : await runHookPost(ledger, stdinText, { harness, includeReadOnly, failOpen });
      if (out.stdout) process.stdout.write(`${out.stdout}\n`);
      if (out.stderr) process.stderr.write(`${out.stderr}\n`);
      if (out.exitCode !== 0) process.exit(out.exitCode);
      return;
    }
    console.error("Usage: action-ledger hook <install|pre|post|context>");
    process.exit(2);
  }

  if (cmd === "record") {
    const action = flagValue(rest, "--action");
    const target = flagValue(rest, "--target");
    if (!action || !target) {
      console.error(
        "Usage: action-ledger record --action <name> --target <ref> [--summary ...] [--rationale ...]",
      );
      process.exit(2);
    }
    const summary = flagValue(rest, "--summary");
    const rationale = flagValue(rest, "--rationale");
    const outcomeStatus = (flagValue(rest, "--outcome") ?? "succeeded") as OutcomeStatus;
    const inputRaw = flagValue(rest, "--input");
    const input = inputRaw ? (JSON.parse(inputRaw) as Record<string, unknown>) : {};
    const res = await ledger.record({
      action,
      target,
      input,
      risk: "standard",
      ...(summary ? { summary } : {}),
      ...(rationale ? { rationale } : {}),
      outcome: { status: outcomeStatus },
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "feedback") {
    const action = flagValue(rest, "--action");
    const signal = flagValue(rest, "--signal") as FeedbackSignal | undefined;
    const format = (flagValue(rest, "--format") ?? "markdown").toLowerCase();
    const limitRaw = flagValue(rest, "--limit");
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : format === "markdown" ? 5 : 50;
    const q = {
      ...(action ? { action } : {}),
      ...(signal ? { signal } : {}),
      limit,
    };
    if (format === "markdown" || format === "md") {
      process.stdout.write(await ledger.getGuidanceMarkdown(q));
      return;
    }
    const res = await ledger.listFeedback(q);
    if (format === "jsonl" || format === "ndjson") {
      for (const item of res.feedback) {
        process.stdout.write(`${JSON.stringify(item)}\n`);
      }
      return;
    }
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "status") {
    const actionId = rest[0];
    if (!actionId) {
      console.error("Usage: action-ledger status <actionId>");
      process.exit(2);
    }
    const detail = await ledger.getAction(actionId);
    console.log(JSON.stringify(detail, null, 2));
    return;
  }

  if (cmd === "receipts") {
    const idx = rest.indexOf("--action");
    if (idx >= 0) {
      const actionId = rest[idx + 1];
      if (!actionId || actionId.startsWith("-")) {
        console.error("Usage: action-ledger receipts --action <actionId>");
        process.exit(2);
      }
      const res = await ledger.listReceipts({ actionId });
      const offline = {
        ok: res.receipts.every((r) => verifyReceiptRecord(r).ok),
        count: res.receipts.length,
      };
      console.log(JSON.stringify({ ...res, offline }, null, 2));
      if (!offline.ok) process.exit(1);
      return;
    }
    const res = await ledger.exportAllReceipts();
    const offline = verifyReceiptChain(res.receipts);
    const completeMatch =
      offline.ok &&
      offline.count === res.verification.count &&
      offline.headHash === res.verification.headHash;
    console.log(JSON.stringify({ ...res, offline, completeMatch }, null, 2));
    if (!completeMatch) process.exit(1);
    return;
  }

  if (cmd === "mcp") {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
        );
        continue;
      }
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as { jsonrpc?: unknown }).jsonrpc !== "2.0" ||
        typeof (parsed as { method?: unknown }).method !== "string"
      ) {
        const errId =
          parsed &&
          typeof parsed === "object" &&
          (typeof (parsed as { id?: unknown }).id === "string" ||
            typeof (parsed as { id?: unknown }).id === "number")
            ? (parsed as { id: string | number }).id
            : null;
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: errId, error: { code: -32600, message: "Invalid Request" } })}\n`,
        );
        continue;
      }
      const req = parsed as JsonRpcRequest;
      try {
        const response = await handleMcpRequest(ledger, req);
        if (response !== null && req.id !== undefined) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      } catch (err) {
        if (req.id !== undefined) {
          process.stdout.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: req.id ?? null,
              error: {
                code: -32603,
                message: err instanceof Error ? err.message : "Internal error",
              },
            })}\n`,
          );
        }
      }
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printUsage();
  process.exit(2);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
