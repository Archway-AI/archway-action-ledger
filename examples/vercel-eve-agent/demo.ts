/**
 * Runnable Vercel `eve` / AI SDK demo against Archway Action Ledger (`pnpm dev:demo`).
 *
 * Demonstrates:
 * 1. `addOrderTag` -> policy auto-allows & executes immediately with a verifiable receipt.
 * 2. `issueRefund` ($125 > $50 cap) -> pauses cleanly without issuing a refund and hands
 *    the agent an `approvalUrl` for human approval in Cockpit or Slack.
 */
import { createEveCommerceTools } from "./tools.ts";

async function run() {
  const ledgerUrl = process.env["ACTION_LEDGER_URL"] ?? "http://localhost:4100";
  const apiKey = process.env["ACTION_LEDGER_API_KEY"];
  if (!apiKey) {
    console.error(
      "Set ACTION_LEDGER_API_KEY (printed by `pnpm dev:demo` or minted in Cockpit /controls).",
    );
    process.exit(1);
  }

  const { addOrderTag, issueRefund } = createEveCommerceTools({ ledgerUrl, apiKey });

  const tagResult = await addOrderTag.execute({ orderId: "ORD-2026", tag: "eve-triaged" });
  console.log("1. addOrderTag (auto-allowed):", JSON.stringify(tagResult, null, 2));

  const refundResult = await issueRefund.execute({
    orderId: "ORD-2026",
    amountCents: 12500,
    reason: "damaged_in_transit",
  });
  console.log("2. issueRefund (human approval required):", JSON.stringify(refundResult, null, 2));
}

void run();
