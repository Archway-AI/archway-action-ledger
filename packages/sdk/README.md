# @archwayai/action-ledger

Hook-in governance SDK, Vercel AI SDK tool wrapper, agent-safe stdio MCP server, and `action-ledger` CLI for Archway Action Ledger (Apache-2.0).

## Governed execution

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

## Vercel AI SDK and `eve` agents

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

## Observe-first hooks

```ts
const sendReply = ledger.wrap(rawSendReply, {
  action: "gorgias.reply.send",
  mode: "observe",
  target: (i) => `ticket:${i.ticketId}`,
  rationale: () => "Sent SLA update",
});

await ledger.outcome(actionId, { status: "positive", summary: "Customer rated 5/5" });
const guidanceMarkdown = await ledger.getGuidanceMarkdown({ action: "gorgias.", limit: 5 });
```

## CLI hooks, offline verification, and stdio MCP

```bash
npx @archwayai/action-ledger hook install claude-code
npx @archwayai/action-ledger verify-receipt receipts.json
ACTION_LEDGER_URL=http://localhost:4100 ACTION_LEDGER_API_KEY=al_live_... npx @archwayai/action-ledger mcp
```

This package re-exports `verifyWarrantToken`, `verifyReceiptChain`, `verifyReceiptRecord`, and `canonicalDigest` from `@archwayai/action-ledger-core`.
