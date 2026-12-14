#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  verifyReceiptChain,
  verifyReceiptRecord,
  type ReceiptRecord,
} from "@archwayai/action-ledger-core";
import { createActionLedger } from "./client.ts";
import { handleMcpRequest, type JsonRpcRequest } from "./mcp.ts";

/**
 * `action-ledger` CLI — agent-first (`--json`) and human-friendly governance CLI.
 *
 * Commands:
 * - `action-ledger verify-receipt <file.json>`  — Offline cryptographic receipt-chain verification (zero network/DB!)
 * - `action-ledger status <actionId>`           — Inspect action status & approval URL
 * - `action-ledger receipts [--action <id>]`    — Fetch & verify org receipts
 * - `action-ledger mcp`                         — Run the agent-safe JSON-RPC 2.0 MCP server over stdio
 * - `action-ledger dev`                         — Print 60-second local sandbox startup guide
 */

function printUsage(): void {
  console.log(`action-ledger (Archway Action Ledger CLI)

Usage:
  action-ledger verify-receipt <file.json>  Verify a receipt bundle completely offline
  action-ledger status <actionId>           Fetch action state (needs ACTION_LEDGER_URL + ACTION_LEDGER_API_KEY)
  action-ledger receipts [--action <id>]    Fetch & verify receipt chain
  action-ledger mcp                         Run the agent-safe JSON-RPC 2.0 MCP server over stdio
  action-ledger dev                         Show quickstart commands for local Postgres + server + Cockpit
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

  const url = process.env["ACTION_LEDGER_URL"];
  const apiKey = process.env["ACTION_LEDGER_API_KEY"];
  if (!url || !apiKey) {
    console.error("Set ACTION_LEDGER_URL and ACTION_LEDGER_API_KEY environment variables.");
    process.exit(2);
  }
  const ledger = createActionLedger({ url, apiKey });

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
