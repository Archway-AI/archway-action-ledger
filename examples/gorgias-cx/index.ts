/**
 * Gorgias CX Example — 40 lines, zero hosted modules or migrations.
 *
 * Dry-run (default): logs the governed action & receipt without calling Gorgias.
 * Live mode (`GORGIAS_DOMAIN` + `GORGIAS_EMAIL` + `GORGIAS_API_KEY` + `GORGIAS_TICKET_ID`):
 * adds a real internal note to the named Gorgias ticket only after Action Ledger approves & issues a warrant!
 */
import { createActionLedger } from "@archwayai/action-ledger";

async function run() {
  const ledgerUrl = process.env["ACTION_LEDGER_URL"] ?? "http://127.0.0.1:4100";
  const apiKey = process.env["ACTION_LEDGER_API_KEY"];
  const domain = process.env["GORGIAS_DOMAIN"]?.trim();
  const email = process.env["GORGIAS_EMAIL"]?.trim();
  const gorgiasKey = process.env["GORGIAS_API_KEY"]?.trim();
  const liveTicketId = process.env["GORGIAS_TICKET_ID"]?.trim();
  const anyLiveVar = Boolean(domain || email || gorgiasKey);
  if (anyLiveVar && (!domain || !email || !gorgiasKey || !liveTicketId)) {
    console.error(
      "Live Gorgias mode requires all four env vars: GORGIAS_DOMAIN, GORGIAS_EMAIL, GORGIAS_API_KEY, and GORGIAS_TICKET_ID.",
    );
    process.exit(1);
  }
  const ticketId = liveTicketId ?? "demo-ticket-42";
  const body =
    process.env["NOTE_BODY"] ??
    `Archway Action Ledger check (${new Date().toISOString().slice(0, 10)}): internal note from approved test.`;

  if (!apiKey) {
    console.error("Set ACTION_LEDGER_API_KEY (get one from `pnpm dev:demo` or Cockpit /controls).");
    process.exit(1);
  }

  const ledger = createActionLedger({ url: ledgerUrl, apiKey });

  const out = await ledger.govern(
    {
      action: "gorgias.note.add",
      target: `ticket:${ticketId}`,
      subject: `ticket:${ticketId}`,
      risk: "standard",
      agentName: "cx-support-agent",
      summary: `Add internal note on Gorgias ticket #${ticketId}`,
      input: { ticketId, body, channel: "internal-note" },
    },
    async (warrant) => {
      if (!domain || !email || !gorgiasKey) {
        return { dryRun: true, ticketId, warrantId: warrant.actionId };
      }
      const res = await fetch(
        `https://${domain}/api/tickets/${encodeURIComponent(ticketId)}/messages`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${Buffer.from(`${email}:${gorgiasKey}`).toString("base64")}`,
            "content-type": "application/json",
            "idempotency-key": warrant.actionId,
          },
          body: JSON.stringify({
            channel: "internal-note",
            via: "api",
            from_agent: true,
            sender: { email },
            body_text: body,
          }),
        },
      );
      if (!res.ok) throw new Error(`Gorgias HTTP ${res.status}`);
      return (await res.json()) as { id: number };
    },
    {
      waitForApprovalMs: Number(process.env["WAIT_MS"] ?? "300000"),
      onPendingApproval: (a) => {
        console.log(`Waiting for human approval in Slack or Cockpit: ${a.approvalUrl}`);
      },
      providerRefOf: (r) =>
        r && typeof r === "object" && "id" in r
          ? `gorgias_msg_${String((r as { id: unknown }).id)}`
          : undefined,
    },
  );

  console.log(JSON.stringify(out, null, 2));
}

void run();
