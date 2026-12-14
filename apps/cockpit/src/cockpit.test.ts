import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CockpitAction } from "./lib/api";
import { deriveImpactPreview } from "./lib/impact-preview";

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
  it("uses public @archwayai/ui@^0.2.1 with zero vendored tarballs or @base-ui/react", () => {
    const pkg = JSON.parse(readFileSync(join(cockpitRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@archwayai/ui"]).toMatch(/^\^0\.2\.[1-9]|^\^0\.[3-9]\./);
    expect(pkg.dependencies["@base-ui/react"]).toBeUndefined();
    expect(Object.keys(pkg.dependencies).some((dep) => dep.startsWith("@archway-ai/"))).toBe(false);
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

  it("wires <ImpactPreview /> into DecisionCard without raw hashes on the card trustLine", () => {
    const reqSrc = readFileSync(join(cockpitRoot, "src/app/requests/page.tsx"), "utf8");
    expect(reqSrc).toContain("ImpactPreview");
    expect(reqSrc).toContain("artifact={<ImpactPreview {...impact} />}");
    expect(reqSrc).not.toMatch(/trustLine=\{[^}]*payloadSha256/);
  });

  it("projects wedge impactPreview deterministically, stays fail-quiet on 0 exceptions, and strips PII/hashes", () => {
    // 1. Valid wedge-provided impactPreview (bound inside canonical input) passes through cleanly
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
      ],
      exceptionsCount: 1,
      exceptionsLabel: "1 spend-cap threshold exceeded",
      notice: "Deterministic preview bound into digest.",
    });

    // 2. Zero exceptions stay fail-quiet (exceptionsCount and exceptionsLabel omitted)
    const zeroExc = deriveImpactPreview(
      makeAction({
        input: {
          impactPreview: {
            scopeLabel: "Campaign audience check",
            metrics: [{ label: "Recipients", value: "1,420", tone: "positive" }],
            exceptionsCount: 0,
            exceptionsLabel: "0 exceptions",
          },
        },
      }),
    );
    expect(zeroExc.exceptionsCount).toBeUndefined();
    expect(zeroExc.exceptionsLabel).toBeUndefined();

    // 3. Untrusted PII (email), raw hex hashes, and internal token/trace IDs are rejected safely
    const tainted = deriveImpactPreview(
      makeAction({
        target: "customer:alice@example.com",
        input: {
          impactPreview: {
            scopeLabel: "Hash aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            metrics: [
              { label: "Customer", value: "alice@example.com" },
              {
                label: "Commit",
                value: "1218b95455fc689f25a2ce424d3bc93488aec3e1739e71bc2db024f4e7c172af",
              },
              { label: "Warrant", value: "war_v1.payload.signature1234" },
            ],
            notice: "Contact bob@example.com for rcpt_01test00000000000000000000",
          },
        },
      }),
    );
    // Falls back to deterministic metadata and replaces tainted email target
    expect(tainted.scopeLabel).toBe("Governed action impact");
    expect(
      tainted.metrics.some((m) => m.label === "Financial impact" && m.value === "$125.00"),
    ).toBe(true);
    expect(JSON.stringify(tainted)).not.toMatch(/@|war_v1|rcpt_|[0-9a-f]{24,}/i);
  });
});
