#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { verifyReceiptChain, type ReceiptRecord } from "@archwayai/action-ledger-core";
import { createActionLedger } from "./client.ts";

/**
 * `action-ledger` CLI — agent-first (`--json`) and human-friendly governance CLI.
 *
 * Commands:
 * - `action-ledger verify-receipt <file.json>`  — Offline cryptographic receipt-chain verification (zero network/DB!)
 * - `action-ledger status <actionId>`           — Inspect action status & approval URL
 * - `action-ledger receipts [--action <id>]`    — Fetch & verify org receipts
 * - `action-ledger dev`                         — Print 60-second local sandbox startup guide
 */

function printUsage(): void {
  console.log(`action-ledger (Archway Action Ledger CLI)

Usage:
  action-ledger verify-receipt <file.json>  Verify a receipt bundle completely offline
  action-ledger status <actionId>           Fetch action state (needs ACTION_LEDGER_URL + ACTION_LEDGER_API_KEY)
  action-ledger receipts [--action <id>]    Fetch & verify receipt chain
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
    const raw = JSON.parse(readFileSync(file, "utf8")) as
      ReceiptRecord[] | { receipts: ReceiptRecord[] };
    const list = Array.isArray(raw) ? raw : raw.receipts;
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
    const actionId = idx >= 0 ? rest[idx + 1] : undefined;
    const res = await ledger.listReceipts(actionId);
    if (!actionId) {
      const offline = verifyReceiptChain(res.receipts);
      console.log(JSON.stringify({ ...res, offline }, null, 2));
      if (!offline.ok) process.exit(1);
    } else {
      console.log(JSON.stringify(res, null, 2));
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
