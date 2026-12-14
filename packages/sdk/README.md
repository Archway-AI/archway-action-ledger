# @archwayai/action-ledger

5-line hook-in governance SDK, Vercel AI SDK / `eve` tool wrapper, strictly agent-safe stateless MCP server, and `action-ledger` CLI for **Archway Action Ledger** (Apache-2.0).

## 5-Line Hook-In Governance

```ts
import { createActionLedger } from "@archwayai/action-ledger";

const ledger = createActionLedger({
  url: process.env.ACTION_LEDGER_URL!,
  apiKey: process.env.ACTION_LEDGER_API_KEY!,
});

const out = await ledger.govern(
  {
    action: "gorgias.note.add",
    target: `ticket:${ticketId}`,
    input: { ticketId, body },
    risk: "standard",
  },
  async (warrant) => gorgias.addNote(ticketId, body, { idempotencyKey: warrant.actionId }),
);
```

## Vercel AI SDK / `eve` Agents

```ts
import { governedTool } from "@archwayai/action-ledger/ai-sdk";

const refundTool = governedTool(rawRefundTool, {
  ledger,
  action: "shopify.refund.create",
  risk: "high",
  target: (i) => `order:${i.orderId}`,
  amountCents: (i) => i.amountCents,
  currency: "USD",
});
```

## Offline Receipt Verification & Stdio MCP Server

```bash
# Verify a receipt bundle completely offline
npx @archwayai/action-ledger verify-receipt receipts.json

# Start the agent-safe JSON-RPC 2.0 MCP server over stdio
ACTION_LEDGER_URL=http://localhost:4100 ACTION_LEDGER_API_KEY=al_live_... npx @archwayai/action-ledger mcp
```

Also re-exports `verifyWarrantToken`, `verifyReceiptChain`, `verifyReceiptRecord`, and `canonicalDigest` directly from `@archwayai/action-ledger`.
