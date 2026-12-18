import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CockpitAction } from "./lib/api";
import {
  deriveImpactPreview,
  extractSafeEvidence,
  formatMoney,
  humanizePolicyReason,
  isSafeCardText,
  projectDecisionCard,
  safeTraceUrl,
} from "./lib/impact-preview";

const cockpitRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function makeAction(overrides: Partial<CockpitAction> = {}): CockpitAction {
  return {
    id: "act_01test00000000000000000000",
    orgId: "org_01test00000000000000000000",
    action: "shopify.refund.create",
    target: "order:9912",
    input: { orderId: "9912" },
    payloadSha256: "a".repeat(64),
    subjectRef: null,
    risk: "high",
    amountCents: 12500,
    currency: "USD",
    summary: "Issue $125.00 USD refund on order #9912",
    agentId: "eve-cx-agent",
    agentName: "eve-cx-agent",
    status: "pending_approval",
    policyReason: "exceeds_max_amount_cap",
    expiresAt: "2026-12-14T00:00:00.000Z",
    createdAt: "2026-12-13T23:45:00.000Z",
    approvalUrl: "http://localhost:4101/requests?action=act_01",
    ...overrides,
  };
}

describe("apps/cockpit invariants", () => {
  it("uses public @archwayai/ui@^0.10.0 with zero vendored tarballs or @base-ui/react", () => {
    const pkg = JSON.parse(readFileSync(join(cockpitRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@archwayai/ui"]).toMatch(/^\^0\.(?:2\.[1-9]|[3-9]\.|[1-9]\d\.)/);
    expect(pkg.dependencies["@base-ui/react"]).toBeUndefined();
    expect(Object.keys(pkg.dependencies).some((dep) => dep.startsWith("@archway-ai/"))).toBe(false);
  });

  it("enforces Archway New v3 app surface typography & Activity/Brief read-only invariants", () => {
    const layoutSrc = readFileSync(join(cockpitRoot, "src/app/layout.tsx"), "utf8");
    expect(layoutSrc).toContain('data-ds-surface="app"');
    expect(layoutSrc).toContain("Instrument_Sans");
    expect(layoutSrc).toContain("Geist_Mono");
    expect(layoutSrc).not.toContain("Inter");

    const activitySrc = readFileSync(join(cockpitRoot, "src/app/activity/page.tsx"), "utf8");
    expect(activitySrc).toContain("Reinforce (+)");
    expect(activitySrc).toContain("submitFeedback");
  });

  it("extracts fail-closed EvidenceThumb props and validates trace URLs safely", () => {
    expect(
      extractSafeEvidence(
        makeAction({
          input: {
            evidence: {
              url: "https://cdn.example.com/damage-photo.png",
              alt: "Damaged cover preview",
              mode: "blur_with_details_link",
              badge: "Photo QA",
            },
          },
        }),
        "#details-1",
      ),
    ).toEqual({
      src: "https://cdn.example.com/damage-photo.png",
      alt: "Damaged cover preview",
      mode: "blur_with_details_link",
      badge: "Photo QA",
      detailsHref: "#details-1",
    });

    // Reject javascript: URLs and unknown modes fail-closed to omit_link_only
    expect(
      extractSafeEvidence(
        makeAction({
          input: {
            evidence: { url: "javascript:alert(1)", mode: "inline", alt: "alice@example.com" },
          },
        }),
      ),
    ).toBeNull();
    expect(
      extractSafeEvidence(
        makeAction({
          input: { evidence: { mode: "unknown_mode", alt: "alice@example.com" } },
        }),
      ),
    ).toEqual({ alt: "Action evidence preview", mode: "omit_link_only" });

    expect(safeTraceUrl({ trace: { url: "https://traces.example.com/tr_1" } })).toBe(
      "https://traces.example.com/tr_1",
    );
    expect(safeTraceUrl({ trace: { url: "javascript:alert(1)" } })).toBeNull();
  });

  it("keeps Executive Brief strictly read-only with zero approval buttons", () => {
    const briefSrc = readFileSync(join(cockpitRoot, "src/app/brief/page.tsx"), "utf8");
    expect(briefSrc).toContain('data-read-only="true"');
    expect(briefSrc).toContain("ExecutiveAwarenessList");
    expect(briefSrc).not.toMatch(/<Button|onApprove|decide\(/);
  });

  it("scans @archwayai/ui/dist in Tailwind v4 globals.css so shared components stay styled", () => {
    const css = readFileSync(join(cockpitRoot, "src/app/globals.css"), "utf8");
    expect(css).toContain('@source "../../node_modules/@archwayai/ui/dist"');
  });

  it("wires <ImpactPreview />, card projection, hash-linked details, and disclosure a11y into RequestsPage", () => {
    const reqSrc = readFileSync(join(cockpitRoot, "src/app/requests/page.tsx"), "utf8");
    expect(reqSrc).toContain("ImpactPreview");
    expect(reqSrc).toContain("projectDecisionCard");
    expect(reqSrc).toContain("artifact={<ImpactPreview {...card.impact} />}");
    expect(reqSrc).toContain("hashchange");
    expect(reqSrc).toContain("aria-expanded={isExpanded}");
    expect(reqSrc).toContain("aria-controls={isExpanded ? `details-${a.id}` : undefined}");
    expect(reqSrc).not.toMatch(/trustLine=\{[^}]*payloadSha256/);
  });

  it("projects wedge impactPreview deterministically, stays fail-quiet on 0 exceptions, and enforces metric bounds", () => {
    const withWedge = deriveImpactPreview(
      makeAction({
        input: {
          orderId: "9912",
          impactPreview: {
            scopeLabel: "Order #9912 refund replay",
            metrics: [
              {
                label: "Refund amount",
                value: "$125.00",
                delta: "+$75 over cap",
                tone: "warning",
              },
              { label: "Refund amount", value: "duplicate-ignored" },
              { label: "Daily cap remaining", value: "$58.00", tone: "neutral" },
              { label: "Invalid tone", value: "ok", tone: "toString" },
            ],
            exceptionsCount: 1,
            exceptionsLabel: "1 spend-cap threshold exceeded",
            notice: "Deterministic preview bound into digest.",
          },
        },
      }),
    );
    expect(withWedge).toEqual({
      scopeLabel: "Order #9912 refund replay",
      metrics: [
        { label: "Refund amount", value: "$125.00", delta: "+$75 over cap", tone: "warning" },
        { label: "Daily cap remaining", value: "$58.00", tone: "neutral" },
        { label: "Invalid tone", value: "ok" },
      ],
      exceptionsCount: 1,
      exceptionsLabel: "1 spend-cap threshold exceeded",
      notice: "Deterministic preview bound into digest.",
    });

    // Zero / negative / float / NaN / string exceptionsCount stay fail-quiet
    for (const badCount of [0, -2, 1.5, Number.NaN, "2"]) {
      const res = deriveImpactPreview(
        makeAction({
          input: {
            impactPreview: {
              scopeLabel: "Campaign audience check",
              metrics: [{ label: "Recipients", value: "1,420", tone: "positive" }],
              exceptionsCount: badCount,
              exceptionsLabel: "Should stay hidden",
            },
          },
        }),
      );
      expect(res.exceptionsCount).toBeUndefined();
      expect(res.exceptionsLabel).toBeUndefined();
    }

    // Caps at 6 metrics and rejects malformed shapes cleanly back to deterministic fallback
    const capped = deriveImpactPreview(
      makeAction({
        input: {
          impactPreview: {
            metrics: Array.from({ length: 10 }, (_, i) => ({
              label: `Metric ${i + 1}`,
              value: `${i + 1}`,
            })),
          },
        },
      }),
    );
    expect(capped.metrics).toHaveLength(6);

    for (const malformed of [null, 42, "bad", [], { metrics: "not-array" }, { metrics: [] }]) {
      const res = deriveImpactPreview(makeAction({ input: { impactPreview: malformed } }));
      expect(res.metrics.some((m) => m.label === "Financial impact")).toBe(true);
    }
  });

  it("scrubs emails, phone numbers, UUIDs, hashes, and all internal ID prefixes across the entire DecisionCard", () => {
    const badSamples = [
      "alice@example.com",
      "+1-555-867-5309",
      "(415) 555-0199",
      "550e8400-e29b-41d4-a716-446655440000",
      "0x1218b95455fc689f25a2ce424d3bc934",
      "sha256_1218b95455fc689f25a2ce424d3bc934",
      "war_v1.payload.signature1234",
      "al_live_secretkey1234",
      "al_dev_secretkey1234",
      "org_01test0001",
      "agt_eve_cx",
      "act_01test0001",
      "rcpt_01test0001",
      "pol_01test0001",
      "sw_01test0001",
      "key_01test0001",
      "dec_01test0001",
    ];
    for (const sample of badSamples) {
      expect(isSafeCardText(sample, 128), sample).toBe(false);
    }
    // Safe dates, order refs, and amounts must pass
    for (const ok of ["Order #9912", "2026-12-13", "$125.00", "+$75 over auto cap"]) {
      expect(isSafeCardText(ok, 128), ok).toBe(true);
    }

    const projected = projectDecisionCard(
      makeAction({
        target: "customer:alice@example.com",
        summary: "Refund +1-555-867-5309 for alice@example.com",
        agentName: null,
        agentId: "agt_eve_cx",
        policyReason: "toString",
        input: {
          impactPreview: {
            scopeLabel: "Hash 0x1218b95455fc689f25a2ce424d3bc934",
            metrics: [
              { label: "Customer", value: "alice@example.com" },
              { label: "Warrant", value: "war_v1.payload.signature1234" },
            ],
            notice: "Contact bob@example.com for rcpt_01test00000000000000000000",
          },
        },
      }),
    );
    expect(projected.eyebrow).toBe("shopify.refund.create · Agent · $125.00");
    expect(projected.headline).toBe("Review shopify.refund.create");
    expect(projected.trustLine).toBe("Policy: toString · Payload digest verified");
    expect(projected.impact.scopeLabel).toBe("Governed action impact");
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toMatch(/@|555-867-5309|agt_eve_cx|war_v1|rcpt_|0x[0-9a-f]{24}/i);
  });

  it("maps real packages/core policy.ts reasons and formats ISO-4217 minor units accurately", () => {
    expect(humanizePolicyReason("policy_requires_approval")).toBe("Policy requires human sign-off");
    expect(humanizePolicyReason("no_matching_policy_rule")).toBe(
      "No matching policy rule (fail-closed)",
    );
    expect(humanizePolicyReason("critical_risk_floor")).toBe("Critical-risk approval floor");
    expect(humanizePolicyReason("policy_rule_denied")).toBe("Blocked by policy rule");
    expect(humanizePolicyReason("kill_switch_active:org")).toBe("Blocked by org kill switch");
    expect(humanizePolicyReason("kill_switch_active:custom")).toBe("Blocked by active kill switch");
    expect(humanizePolicyReason("toString")).toBe("toString");
    expect(humanizePolicyReason("leaked_alice@example.com")).toBe("Human approval required");

    expect(formatMoney(12500, "USD")).toBe("$125.00");
    expect(formatMoney(1500, "JPY")).toBe("¥1,500");
    expect(formatMoney(12500, "KWD")).toBe("KWD\u00a012.500");
    expect(formatMoney(Number.NaN, "USD")).toBeNull();
    expect(formatMoney(100, "INVALID")).toBeNull();
  });

  it("uses literal dot notation for NEXT_PUBLIC_ACTION_LEDGER_URL so Next.js inlines it in client bundles", () => {
    const apiSrc = readFileSync(join(cockpitRoot, "src/lib/api.ts"), "utf8");
    expect(apiSrc).toContain("process.env.NEXT_PUBLIC_ACTION_LEDGER_URL");
    expect(apiSrc).not.toContain('process.env["NEXT_PUBLIC_ACTION_LEDGER_URL"]');
  });

  it("resolves Vercel Preview vs Production origins cleanly without Production shadowing Preview", async () => {
    const { resolveRuntimeOrigins } = await import("./lib/server-runtime");

    const preview = resolveRuntimeOrigins({
      VERCEL_ENV: "preview",
      VERCEL_PROJECT_PRODUCTION_URL: "ledger.example.com",
      VERCEL_BRANCH_URL: "action-ledger-git-feat.vercel.app",
      VERCEL_URL: "action-ledger-abc123.vercel.app",
    });
    expect(preview.origin).toBe("https://action-ledger-git-feat.vercel.app");
    expect(preview.cockpitOrigin).toBe("https://action-ledger-git-feat.vercel.app");
    expect(preview.trustedOrigins).toContain("https://action-ledger-git-feat.vercel.app");
    expect(preview.trustedOrigins).toContain("https://action-ledger-abc123.vercel.app");
    expect(preview.trustedOrigins).not.toContain("https://ledger.example.com");

    const prod = resolveRuntimeOrigins({
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "ledger.example.com",
      VERCEL_URL: "action-ledger-prod123.vercel.app",
    });
    expect(prod.origin).toBe("https://ledger.example.com");
    expect(prod.cockpitOrigin).toBe("https://ledger.example.com");
    expect(prod.trustedOrigins).toEqual(["https://ledger.example.com"]);

    const explicit = resolveRuntimeOrigins({
      VERCEL_ENV: "preview",
      ACTION_LEDGER_ORIGIN: "https://api.example.com/",
      COCKPIT_ORIGIN: "https://app.example.com/",
      VERCEL_URL: "action-ledger-abc123.vercel.app",
    });
    expect(explicit.origin).toBe("https://api.example.com");
    expect(explicit.cockpitOrigin).toBe("https://app.example.com");
    expect(explicit.trustedOrigins).toContain("https://api.example.com");
    expect(explicit.trustedOrigins).toContain("https://app.example.com");
    expect(explicit.trustedOrigins).toContain("https://action-ledger-abc123.vercel.app");
  });

  it("fails closed with 503 + no-store when embedded server env vars are unset or invalid", async () => {
    const { handleActionLedgerRequest } = await import("./lib/server-runtime");
    const prevDb = process.env["DATABASE_URL"];
    const prevAuth = process.env["ACTION_LEDGER_AUTH_SECRET"];
    const prevWarrant = process.env["ACTION_LEDGER_WARRANT_SECRET"];
    delete process.env["DATABASE_URL"];
    try {
      const res = await handleActionLedgerRequest(new Request("http://localhost:4101/health"));
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("embedded_server_not_configured");

      // Invalid secret (< 32 bytes) must return sanitized 503 JSON, not uncaught 500 HTML
      process.env["DATABASE_URL"] = "postgres://al_app:pass@127.0.0.1:5432/test";
      process.env["ACTION_LEDGER_AUTH_SECRET"] = "short";
      process.env["ACTION_LEDGER_WARRANT_SECRET"] = "short";
      const badRes = await handleActionLedgerRequest(new Request("http://localhost:4101/health"));
      expect(badRes.status).toBe(503);
      expect(badRes.headers.get("cache-control")).toBe("no-store");
      const badBody = (await badRes.json()) as { code: string };
      expect(badBody.code).toBe("embedded_server_init_failed");
    } finally {
      if (prevDb !== undefined) process.env["DATABASE_URL"] = prevDb;
      else delete process.env["DATABASE_URL"];
      if (prevAuth !== undefined) process.env["ACTION_LEDGER_AUTH_SECRET"] = prevAuth;
      else delete process.env["ACTION_LEDGER_AUTH_SECRET"];
      if (prevWarrant !== undefined) process.env["ACTION_LEDGER_WARRANT_SECRET"] = prevWarrant;
      else delete process.env["ACTION_LEDGER_WARRANT_SECRET"];
    }
  });
});
