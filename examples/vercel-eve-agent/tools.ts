/**
 * Vercel `eve` / AI SDK Governed Agent Example.
 *
 * Shows two governed tools (`addOrderTag` auto-allowed under policy; `issueRefund` routed to Slack/Cockpit
 * approval above cap) sharing one Action Ledger org, kill switch, and verifiable receipt chain.
 */
import { createActionLedger } from "@archwayai/action-ledger";
import { governedTool } from "@archwayai/action-ledger/ai-sdk";

export function createEveCommerceTools(opts: { ledgerUrl: string; apiKey: string }) {
  const ledger = createActionLedger({ url: opts.ledgerUrl, apiKey: opts.apiKey });

  const addOrderTag = governedTool(
    {
      description: "Add an operational tag to a Shopify or Archway Commerce order",
      async execute(input: { orderId: string; tag: string }) {
        return { tagged: true, orderId: input.orderId, tag: input.tag };
      },
    },
    {
      ledger,
      action: "commerce.order.tag",
      risk: "low",
      agentName: "eve-ops-agent",
      target: (i) => `order:${i.orderId}`,
      summary: (i) => `Tag order #${i.orderId} as '${i.tag}'`,
    },
  );

  const issueRefund = governedTool(
    {
      description:
        "Issue a customer refund (governed by Action Ledger spend caps & human approval)",
      async execute(input: { orderId: string; amountCents: number; reason: string }) {
        return { refunded: true, orderId: input.orderId, amountCents: input.amountCents };
      },
    },
    {
      ledger,
      action: "shopify.refund.create",
      risk: "high",
      agentName: "eve-cx-agent",
      target: (i) => `order:${i.orderId}`,
      amountCents: (i) => i.amountCents,
      currency: "USD",
      summary: (i) =>
        `Refund $${(i.amountCents / 100).toFixed(2)} on order #${i.orderId} (${i.reason})`,
    },
  );

  return { addOrderTag, issueRefund };
}
