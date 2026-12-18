/**
 * One-command Archway Action Ledger local sandbox (`pnpm dev:demo`).
 *
 * Boots `@archwayai/action-ledger-server` on http://localhost:4100 against local Postgres 17,
 * idempotently seeds a non-sensitive synthetic `demo-brand` org with:
 * - 1 auto-allowed Vercel `eve` order tag (succeeded + receipted)
 * - 2 pending Decision Cards (Gorgias internal note + $125 refund over $50 auto cap)
 * - 1 `outcome_unknown` card ready for human reconciliation
 *
 * Start Postgres first (`docker compose up -d postgres`) and run Cockpit in another terminal
 * (`pnpm --filter @archwayai/action-ledger-cockpit dev`), then sign in at http://localhost:4101/sign-in.
 */
import { createActionLedger } from "../packages/sdk/dist/index.mjs";
import { governedTool } from "../packages/sdk/dist/ai-sdk.mjs";
import {
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  runMigrations,
  serveHttp,
} from "../packages/server/dist/index.mjs";

const DATABASE_URL =
  process.env["DATABASE_URL"] ??
  "postgres://archway:archway_dev_password@127.0.0.1:54329/archway_action_ledger";
const PORT = Number(process.env["PORT"] ?? "4100");
const API_ORIGIN = process.env["ACTION_LEDGER_ORIGIN"] ?? `http://localhost:${PORT}`;
const COCKPIT_ORIGIN = process.env["COCKPIT_ORIGIN"] ?? "http://localhost:4101";

async function main() {
  const pool = createPool(DATABASE_URL);
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    console.error(
      `[dev:demo] Could not connect to Postgres at ${DATABASE_URL}.\n` +
        `Start local Postgres first:\n  docker compose up -d postgres\n`,
    );
    throw err;
  }

  await runMigrations(pool);

  const auth = createActionLedgerAuth({
    pool,
    origin: API_ORIGIN,
    secret:
      process.env["ACTION_LEDGER_AUTH_SECRET"] ??
      "dev-only-change-me-at-least-32-chars-auth-secret!!",
    trustedOrigins: [API_ORIGIN, COCKPIT_ORIGIN, "http://127.0.0.1:4100", "http://127.0.0.1:4101"],
  });
  const service = createActionLedgerService({
    pool,
    auth,
    warrantSecret:
      process.env["ACTION_LEDGER_WARRANT_SECRET"] ??
      "dev-only-change-me-at-least-32-chars-warrant!!",
    cockpitOrigin: COCKPIT_ORIGIN,
  });
  const app = createApp({
    auth,
    service,
    origin: API_ORIGIN,
    cockpitOrigin: COCKPIT_ORIGIN,
  });

  const handle = await serveHttp(app, { host: "127.0.0.1", port: PORT });

  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM al_orgs WHERE slug = 'demo-brand' LIMIT 1`,
  );
  let apiKeyHint = "(existing demo-brand org preserved; mint a new key in Cockpit /controls)";

  if (existing.rows.length === 0) {
    const org = await service.bootstrapOrg({
      slug: "demo-brand",
      name: "Demo Brand (Local Sandbox)",
      ownerEmail: "demo@archway.test",
      ownerPassword: "demo-password-1234",
      ownerName: "Demo Operator",
      initialPolicy: [
        { action: "commerce.order.tag", mode: "auto", description: "Routine order tagging" },
        {
          action: "gorgias.note.add",
          mode: "require_approval",
          description: "CX ticket internal note",
        },
        {
          action: "shopify.refund.create",
          mode: "auto",
          maxAmountCents: 5000,
          dailyCapCents: 10000,
          description: "Auto-refund up to $50 / $100 daily cap",
        },
      ],
    });
    apiKeyHint = org.apiKey;

    const ledger = createActionLedger({ url: API_ORIGIN, apiKey: org.apiKey });

    const addOrderTag = governedTool(
      {
        description: "Tag order",
        async execute(input: { orderId: string; tag: string }) {
          return { tagged: true, ...input };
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
    await addOrderTag.execute({ orderId: "ORD-1042", tag: "vip-replacement" });

    await ledger.propose({
      action: "gorgias.note.add",
      target: "ticket:48291",
      subject: "synthetic-customer-48291",
      risk: "standard",
      agentName: "demo-cx-agent",
      summary: "Add internal refund-eligibility note on synthetic ticket #48291",
      input: {
        ticketId: "48291",
        body: "Order #1042 confirmed damaged in transit; eligible for replacement shipment.",
        channel: "internal-note",
      },
    });

    await ledger.propose({
      action: "shopify.refund.create",
      target: "order:9912",
      subject: "synthetic-customer-9912",
      risk: "high",
      amountCents: 12500,
      currency: "USD",
      agentName: "eve-cx-agent",
      summary: "Issue $125.00 USD refund on synthetic order #9912 (exceeds $50 auto cap)",
      rationale: "Order arrived 6 days past guaranteed date; customer requested full refund.",
      trace: {
        provider: "eve",
        traceId: "tr_demo_9912",
        url: "https://example.com/traces/tr_demo_9912",
      },
      input: {
        orderId: "9912",
        amountCents: 12500,
        currency: "USD",
        reason: "late_delivery",
        impactPreview: {
          scopeLabel: "Order #9912 refund replay",
          metrics: [
            {
              label: "Refund amount",
              value: "$125.00",
              delta: "+$75 over auto cap",
              tone: "warning",
            },
            { label: "Daily auto cap remaining", value: "$58.00", tone: "neutral" },
          ],
          exceptionsCount: 1,
          exceptionsLabel: "1 spend-cap threshold exceeded ($50.00 auto limit)",
          notice: "Deterministic preview bound inside canonical payload digest.",
        },
      },
    });

    const obs = await ledger.record({
      action: "claude.git.commit",
      target: "repo:fieldwork-storefront",
      risk: "low",
      agentName: "claude-code",
      summary: "Committed checkout tax rounding fix on feature branch",
      rationale: "Fixed 1-cent rounding mismatch when store credit combines with free shipping.",
      runId: "run_demo_cli_01",
      trace: {
        provider: "claude-code",
        traceId: "sess_demo_01",
        url: "https://example.com/traces/sess_demo_01",
      },
      input: { branch: "fix/tax-rounding", filesChanged: 2 },
      outcome: { status: "succeeded", summary: "42 unit tests passed; commit pushed" },
    });
    await ledger.outcome(obs.action.id, {
      status: "positive",
      summary: "PR merged cleanly after CI green",
      metrics: { testsPassed: 42 },
    });

    const unk = await ledger.propose({
      action: "shopify.refund.create",
      target: "order:8821",
      subject: "synthetic-customer-8821",
      risk: "standard",
      amountCents: 4200,
      currency: "USD",
      agentName: "eve-cx-agent",
      summary: "Issue $42.00 USD refund on synthetic order #8821",
      input: { orderId: "8821", amountCents: 4200, currency: "USD" },
    });
    if (unk.warrant) {
      await ledger.complete(unk.action.id, {
        warrant: unk.warrant,
        outcome: "unknown",
        errorCode: "upstream_504_timeout",
        summary: "Provider timed out after request dispatch; human reconciliation required.",
      });
    }
  }

  console.log(`
Archway Action Ledger Local Demo Ready
--------------------------------------
API URL:               ${handle.url}
Cockpit URL:           ${COCKPIT_ORIGIN}/sign-in  (run \`pnpm --filter @archwayai/action-ledger-cockpit dev\`)
Demo Login:            demo@archway.test / demo-password-1234
ACTION_LEDGER_API_KEY: ${apiKeyHint}

Try the Vercel eve example in another terminal:
  ACTION_LEDGER_URL=${API_ORIGIN} ACTION_LEDGER_API_KEY=<key> node examples/vercel-eve-agent/demo.ts
`);

  const shutdown = async () => {
    await handle.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main().catch((err) => {
  console.error("[dev:demo] fatal:", err);
  process.exit(1);
});
