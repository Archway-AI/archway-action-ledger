/**
 * Live deployment end-to-end smoke verifier (`pnpm smoke:live`).
 *
 * Exercises any deployed Action Ledger instance (Vercel + Neon, Docker, or local):
 * 1. GET /health
 * 2. Dry-run policy preview (`POST /v1/actions?dryRun=true`)
 * 3. Optional auto-allowed `ledger.govern(...)` action (if policy allows `SMOKE_AUTO_ACTION`)
 * 4. High-risk `$125` refund proposal with deterministic `impactPreview` -> prints live `approvalUrl`
 *    (pass `--wait-seconds=120` to wait for live Slack/Cockpit approval and complete the warrant)
 * 5. Full-chain paginated receipt export + offline cryptographic `verifyReceiptChain()` parity check
 *
 * Required env vars: ACTION_LEDGER_URL, ACTION_LEDGER_API_KEY
 */
import { createActionLedger, verifyReceiptChain } from "../packages/sdk/dist/index.mjs";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    console.error(`[smoke-live] Missing required env var: ${name}`);
    process.exit(2);
  }
  return val;
}

function parseWaitSeconds(): number {
  const arg = process.argv.find((a) => a.startsWith("--wait-seconds="));
  if (!arg) return 0;
  const raw = arg.slice("--wait-seconds=".length);
  if (!/^\d+$/.test(raw)) {
    console.error("[smoke-live] --wait-seconds must be an integer between 0 and 600");
    process.exit(2);
  }
  const n = Number.parseInt(raw, 10);
  if (n < 0 || n > 600) {
    console.error("[smoke-live] --wait-seconds must be between 0 and 600");
    process.exit(2);
  }
  return n;
}

async function main() {
  const baseUrl = requireEnv("ACTION_LEDGER_URL").replace(/\/+$/, "");
  const apiKey = requireEnv("ACTION_LEDGER_API_KEY");
  const waitSeconds = parseWaitSeconds();
  const autoAction = process.env["SMOKE_AUTO_ACTION"]?.trim() || "commerce.order.tag";
  const stamp = new Date().toISOString().replaceAll(":", "").replaceAll(".", "");

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(15_000) });
  if (!healthRes.ok) {
    throw new Error(`GET /health failed with HTTP ${healthRes.status}`);
  }
  const health = (await healthRes.json()) as { ok: boolean; service?: string; version?: string };
  if (!health.ok) {
    throw new Error(`GET /health returned unhealthy payload: ${JSON.stringify(health)}`);
  }

  const ledger = createActionLedger({ url: baseUrl, apiKey });

  // 2. Side-effect-free dry-run preview
  const preview = await ledger.preview({
    action: "shopify.refund.create",
    target: `order:smoke-${stamp}`,
    risk: "high",
    amountCents: 12500,
    currency: "USD",
    input: { orderId: `smoke-${stamp}`, amountCents: 12500, currency: "USD" },
  });

  // 3. Auto-allowed action attempt — preview first so strict default policies do not get a stray pending card
  const autoSpec = {
    action: autoAction,
    target: `order:smoke-auto-${stamp}`,
    risk: "low" as const,
    agentName: "live-smoke-verifier",
    summary: `Live smoke auto-check (${stamp})`,
    input: { tag: "smoke-verified", stamp },
  };
  const autoPreview = await ledger.preview(autoSpec);
  let autoResult:
    | { status: "succeeded"; actionId: string }
    | { status: "skipped_policy_requires_approval" | "skipped_policy_denied"; reason: string }
    | { status: "pending_approval"; actionId: string; approvalUrl: string };
  if (autoPreview.evaluation.decision === "auto") {
    const autoOut = await ledger.govern(autoSpec, async (warrant) => ({
      verified: true,
      warrantActionId: warrant.actionId,
    }));
    autoResult =
      autoOut.status === "succeeded"
        ? { status: "succeeded", actionId: autoOut.action.id }
        : {
            status: "pending_approval",
            actionId: autoOut.action.id,
            approvalUrl: autoOut.approvalUrl,
          };
  } else {
    autoResult = {
      status:
        autoPreview.evaluation.decision === "deny"
          ? "skipped_policy_denied"
          : "skipped_policy_requires_approval",
      reason: autoPreview.evaluation.reason,
    };
  }

  // 4. High-risk approval proposal with deterministic <ImpactPreview />
  const pendingSpec = {
    action: "shopify.refund.create",
    target: `order:smoke-refund-${stamp}`,
    subject: `smoke-customer-${stamp}`,
    risk: "high" as const,
    requireApproval: true,
    amountCents: 12500,
    currency: "USD",
    agentName: "live-smoke-verifier",
    summary: `Live smoke $125.00 USD refund check (${stamp})`,
    input: {
      orderId: `smoke-refund-${stamp}`,
      amountCents: 12500,
      currency: "USD",
      reason: "live_deployment_smoke",
      impactPreview: {
        scopeLabel: "Live smoke refund replay",
        metrics: [
          {
            label: "Refund amount",
            value: "$125.00",
            delta: "+$75 over auto cap",
            tone: "warning",
          },
          { label: "Environment", value: "Live smoke check", tone: "neutral" },
        ],
        exceptionsCount: 1,
        exceptionsLabel: "1 spend-cap threshold exceeded (smoke test)",
        notice: "Deterministic preview bound into canonical payload digest.",
      },
    },
  };

  let approvalResult: {
    status: string;
    actionId: string;
    approvalUrl: string;
    completedReceiptId?: string;
  };
  if (waitSeconds > 0) {
    const out = await ledger.govern(
      pendingSpec,
      async (warrant) => ({ smokeApproved: true, actionId: warrant.actionId }),
      {
        idempotencyKey: `smoke-wait-${stamp}`,
        waitForApprovalMs: waitSeconds * 1000,
        onPendingApproval: (action) => {
          console.error(
            `[smoke-live] Action ${action.id} awaiting human approval — open Cockpit or Slack:\n  ${action.approvalUrl}\nWaiting up to ${waitSeconds}s...`,
          );
        },
      },
    );
    approvalResult =
      out.status === "succeeded"
        ? {
            status: "approved_and_completed",
            actionId: out.action.id,
            approvalUrl: out.action.approvalUrl,
            completedReceiptId: out.receipt.id,
          }
        : {
            status: out.status,
            actionId: out.action.id,
            approvalUrl: out.approvalUrl,
          };
  } else {
    const res = await ledger.propose(pendingSpec);
    approvalResult = {
      status: res.action.status,
      actionId: res.action.id,
      approvalUrl: res.action.approvalUrl,
    };
  }

  // 5. Full receipt export + offline cryptographic chain verification
  const exported = await ledger.exportAllReceipts();
  const offline = verifyReceiptChain(exported.receipts);
  const completeMatch =
    offline.ok &&
    offline.count === exported.verification.count &&
    offline.headHash === exported.verification.headHash;

  console.log(
    JSON.stringify(
      {
        ok: completeMatch,
        baseUrl,
        health,
        preview: {
          dryRun: preview.dryRun,
          decision: preview.evaluation.decision,
          reason: preview.evaluation.reason,
        },
        autoAction: autoResult,
        approvalProposal: approvalResult,
        receiptChain: {
          ok: offline.ok,
          completeMatch,
          count: offline.count,
          headSeq: offline.headSeq,
          headHash: offline.headHash,
        },
      },
      null,
      2,
    ),
  );

  if (!completeMatch) {
    process.exit(1);
  }
}

void main().catch((err) => {
  console.error("[smoke-live] FAILED:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
