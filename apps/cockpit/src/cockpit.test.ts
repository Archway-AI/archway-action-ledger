import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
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
    approvalUrl: "http://localhost:4111/requests?action=act_01",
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
    expect(layoutSrc).toContain("@fontsource-variable/instrument-sans");
    expect(layoutSrc).toContain("@fontsource-variable/geist-mono");
    expect(layoutSrc).not.toContain("Inter");

    const activitySrc = readFileSync(join(cockpitRoot, "src/app/activity/page.tsx"), "utf8");
    expect(activitySrc).toContain("Good call");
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
    expect(briefSrc).toContain("Recent decisions by people");
    expect(briefSrc).toContain("feedbackExportUrl");
    expect(briefSrc).toContain("Export feedback");
    expect(briefSrc).not.toMatch(/onApprove|decide\(|reconcile\(|submitFeedback\(/);
  });

  it("scans @archwayai/ui/dist in Tailwind v4 globals.css so shared components stay styled", () => {
    const css = readFileSync(join(cockpitRoot, "src/app/globals.css"), "utf8");
    expect(css).toContain('@source "../../node_modules/@archwayai/ui/dist"');
  });

  it("wires <ImpactPreview />, card projection, hash-linked details, and disclosure a11y into RequestsPage", () => {
    const reqSrc = readFileSync(join(cockpitRoot, "src/app/requests/page.tsx"), "utf8");
    expect(reqSrc).toContain("ImpactPreview");
    expect(reqSrc).toContain("projectDecisionCard");
    expect(reqSrc).toContain("<ImpactPreview {...card.impact} />");
    expect(reqSrc).toContain("hashchange");
    expect(reqSrc).toContain('<Disclosure summary="For developers">');
    expect(reqSrc).toContain("<Panel");
    expect(reqSrc).toContain("components/panel");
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
      expect(res.metrics.some((m) => m.label === "Amount")).toBe(true);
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
    expect(projected.trustLine).toBe("toString · Verified payload");
    expect(projected.impact.scopeLabel).toBe("Action summary");
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toMatch(/@|555-867-5309|agt_eve_cx|war_v1|rcpt_|0x[0-9a-f]{24}/i);
  });

  it("maps real packages/core policy.ts reasons and formats ISO-4217 minor units accurately", () => {
    expect(humanizePolicyReason("policy_requires_approval")).toBe("A rule asks for a person.");
    expect(humanizePolicyReason("no_matching_policy_rule")).toBe("No matching policy rule");
    expect(humanizePolicyReason("critical_risk_floor")).toBe("Critical risk requires approval");
    expect(humanizePolicyReason("policy_rule_denied")).toBe("Blocked by policy rule");
    expect(humanizePolicyReason("kill_switch_active:org")).toBe("Blocked by organization stop");
    expect(humanizePolicyReason("kill_switch_active:custom")).toBe("Blocked by active kill switch");
    expect(humanizePolicyReason("toString")).toBe("toString");
    expect(humanizePolicyReason("leaked_alice@example.com")).toBe("Human approval required");

    expect(formatMoney(12500, "USD")).toBe("$125.00");
    expect(formatMoney(1500, "JPY")).toBe("¥1,500");
    expect(formatMoney(12500, "KWD")).toBe("KWD\u00a012.500");
    expect(formatMoney(Number.NaN, "USD")).toBeNull();
    expect(formatMoney(100, "INVALID")).toBeNull();
  });

  it("keeps the original units when currency formatting fails", () => {
    const formatter = vi.spyOn(Intl, "NumberFormat").mockImplementation(function () {
      throw new RangeError();
    });
    try {
      expect(formatMoney(1005, "JPY")).toBe("1005 minor units (JPY)");
    } finally {
      formatter.mockRestore();
    }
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

    const localDefault = resolveRuntimeOrigins({});
    expect(localDefault.origin).toBe("http://localhost:4111");
    expect(localDefault.cockpitOrigin).toBe("http://localhost:4111");
    expect(localDefault.trustedOrigins).toEqual(["http://localhost:4111"]);
  });

  it("fails closed with 503 + no-store when embedded server env vars are unset or invalid", async () => {
    const { handleActionLedgerRequest } = await import("./lib/server-runtime");
    const prevDb = process.env["DATABASE_URL"];
    const prevAuth = process.env["ACTION_LEDGER_AUTH_SECRET"];
    const prevWarrant = process.env["ACTION_LEDGER_WARRANT_SECRET"];
    delete process.env["DATABASE_URL"];
    try {
      const res = await handleActionLedgerRequest(new Request("http://localhost:4111/health"));
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("embedded_server_not_configured");

      process.env["DATABASE_URL"] = "postgres://al_app:pass@127.0.0.1:5432/test";
      process.env["ACTION_LEDGER_AUTH_SECRET"] = "short";
      process.env["ACTION_LEDGER_WARRANT_SECRET"] = "short";
      const badRes = await handleActionLedgerRequest(new Request("http://localhost:4111/health"));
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

  it("resolves selected org strictly within member orgs and preserves org params across Cockpit links", async () => {
    const { resolveSelectedOrgId, withOrgParam } = await import("./lib/org-selection");
    const orgs = [
      { id: "org_01alpha", slug: "fieldwork-ops", name: "Fieldwork Ops", role: "owner" },
      { id: "org_01beta", slug: "fieldwork-goods", name: "Fieldwork Goods", role: "owner" },
    ];

    expect(resolveSelectedOrgId(orgs, { queryOrg: "org_01beta", storedOrg: "org_01alpha" })).toBe(
      "org_01beta",
    );
    expect(resolveSelectedOrgId(orgs, { queryOrg: "fieldwork-goods", storedOrg: null })).toBe(
      "org_01beta",
    );
    expect(
      resolveSelectedOrgId(orgs, { queryOrg: "org_foreign_999", storedOrg: "org_01beta" }),
    ).toBe("org_01beta");
    expect(
      resolveSelectedOrgId(orgs, { queryOrg: "org_foreign_999", storedOrg: "org_stale_999" }),
    ).toBe("org_01alpha");
    expect(
      resolveSelectedOrgId([], { queryOrg: "org_01beta", storedOrg: "org_01alpha" }),
    ).toBeNull();

    expect(withOrgParam("/activity", "org_01beta")).toBe("/activity?org=org_01beta");
    expect(withOrgParam("/requests?action=act_123", "org_01beta")).toBe(
      "/requests?action=act_123&org=org_01beta",
    );
    expect(withOrgParam("/requests?org=org_old&action=act_123#details-1", "org_01beta")).toBe(
      "/requests?org=org_01beta&action=act_123#details-1",
    );
    expect(withOrgParam("/ledger", null)).toBe("/ledger");
    expect(withOrgParam("https://evil.example/phish", "org_01beta")).toBe(
      "https://evil.example/phish",
    );
  });

  it("wires shared org switcher into CockpitFrame and all five Cockpit pages", () => {
    const navSrc = readFileSync(join(cockpitRoot, "src/components/cockpit-frame.tsx"), "utf8");
    expect(navSrc).toContain("onSelectOrg(o.id)");
    expect(navSrc).toContain("resolveSelectedOrgId");
    expect(navSrc).toContain("withOrgParam");
    expect(navSrc).toContain("ORG_CHANGE_EVENT");
    expect(navSrc).toContain("Workspace.Provider");

    for (const page of [
      "src/app/requests/page.tsx",
      "src/app/activity/page.tsx",
      "src/app/ledger/page.tsx",
      "src/app/brief/page.tsx",
      "src/app/rules/page.tsx",
      "src/app/agents/page.tsx",
      "src/app/stops/page.tsx",
    ]) {
      const src = readFileSync(join(cockpitRoot, page), "utf8");
      expect(src, page).toContain("useWorkspace()");
      expect(src, page).not.toMatch(/me\.orgs\[0\]\?\.id/);
    }
  });

  it("prevents unbroken monospace ID overflow on /requests and enriches focused action proof", () => {
    const css = readFileSync(join(cockpitRoot, "src/app/globals.css"), "utf8");
    expect(css).toContain(".stack pre");
    expect(css).toContain("overflow-wrap: anywhere");

    const reqSrc = readFileSync(join(cockpitRoot, "src/app/requests/page.tsx"), "utf8");
    expect(reqSrc).toContain('aria-label="Focused action"');
    expect(reqSrc).toContain("a.payloadSha256");
    expect(reqSrc).toContain("a.rationale");
    expect(reqSrc).toContain("a.outcome");
    expect(reqSrc).toContain("safeTraceUrl(a)");
    expect(reqSrc).toContain("JSON.stringify(a, null, 2)");
    expect(css).toContain("white-space: pre-wrap");
    expect(css).toContain("minmax(0, 1fr)");
  });

  it("validates Google OAuth configuration, redirect safety, auth errors, and sign-in button wiring", async () => {
    const { humanizeAuthError, isGoogleOAuthConfigured, isSafeOAuthRedirectUrl } =
      await import("./lib/auth-helpers");

    expect(
      isGoogleOAuthConfigured({
        GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "secret-val",
      }),
    ).toBe(true);
    expect(
      isGoogleOAuthConfigured({ GOOGLE_CLIENT_ID: "only-id", GOOGLE_CLIENT_SECRET: " " }),
    ).toBe(false);
    expect(isGoogleOAuthConfigured({ NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED: "1" })).toBe(true);
    expect(isGoogleOAuthConfigured({})).toBe(false);

    expect(
      isSafeOAuthRedirectUrl(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id=123",
        "https://ledger.example.com",
      ),
    ).toBe(true);
    expect(isSafeOAuthRedirectUrl("http://localhost:4111/requests", "http://localhost:4111")).toBe(
      true,
    );
    expect(isSafeOAuthRedirectUrl("javascript:alert(1)", "https://ledger.example.com")).toBe(false);
    expect(isSafeOAuthRedirectUrl("http://evil.example/steal", "https://ledger.example.com")).toBe(
      false,
    );

    expect(humanizeAuthError("account_not_linked")).toMatch(/email and password|linked/i);
    expect(humanizeAuthError("access_denied")).toMatch(/canceled|cancelled|denied/i);
    expect(humanizeAuthError(null)).toBeNull();

    const signInPageSrc = readFileSync(join(cockpitRoot, "src/app/sign-in/page.tsx"), "utf8");
    const signInFormSrc = readFileSync(
      join(cockpitRoot, "src/app/sign-in/sign-in-form.tsx"),
      "utf8",
    );
    expect(signInPageSrc).toContain("isGoogleOAuthConfigured");
    expect(signInFormSrc).toContain("Continue with Google");
    expect(signInFormSrc).toContain("signInWithGoogle");

    const authSrc = readFileSync(join(cockpitRoot, "../../packages/server/src/auth.ts"), "utf8");
    expect(authSrc).toContain("trustedProviders");
  });

  it("humanizes statuses, receipt verbs, and collapses duplicate feedback entries", async () => {
    const {
      humanizeActor,
      humanizeAttestation,
      humanizeReceiptDetails,
      humanizeReceiptVerb,
      humanizeReasonCode,
      actionObject,
      humanizeStatus,
      summarizeFeedback,
    } = await import("./lib/format");

    expect(humanizeActor("human", "Alex Rivera")).toBe("Alex Rivera");
    expect(humanizeActor("user", "usr_01abc")).toBe("User usr_01abc");
    expect(humanizeActor("agent", "agt_support_cx")).toBe("Agent agt_support_cx");

    expect(actionObject("refund")).toBe("refund");
    expect(actionObject("shopify.refund.create")).toBe("refund");
    expect(actionObject("commerce.order.tag")).toBe("order tag");
    expect(actionObject("price.change")).toBe("price change");
    expect(actionObject("customer.data.delete")).toBe("customer data delete");
    expect(humanizeStatus("pending_approval")).toBe("Needs approval");
    expect(humanizeStatus("outcome_unknown")).toBe("Outcome unknown");
    expect(humanizeStatus("recorded")).toBe("Logged");
    expect(humanizeAttestation("warrant_governed").label).toBe("Gated");
    expect(humanizeAttestation("policy_auto").label).toBe("Auto-allowed");
    expect(humanizeAttestation("agent_reported").label).toBe("Observed");
    expect(humanizeReasonCode("missing_business_rule")).toBe("A rule is missing");
    expect(humanizeReceiptVerb("action.recorded")).toEqual({ label: "Logged", tone: "neutral" });
    expect(humanizeReceiptVerb("action.approved")).toEqual({ label: "Approved", tone: "ok" });
    expect(
      humanizeReceiptDetails("action.recorded", { policyReason: "unmanaged_action_observed" }),
    ).toEqual([]);
    expect(
      humanizeReceiptDetails("action.proposed", {
        decision: "require_approval",
        policyReason: "exceeds_max_amount_cap",
      }),
    ).toEqual(["Approval required", "Over per-action limit"]);

    const baseEntry = {
      actionId: "act_1",
      action: "cli.bash",
      target: "repo",
      agentId: "agt_1",
      agentName: "studio",
      runId: null,
      attestation: "agent_reported" as const,
      rationale: null,
      trace: null,
      outcome: null,
      channel: "cockpit" as const,
      source: "feedback" as const,
      createdAt: "2026-12-20T12:00:00.000Z",
    };
    const grouped = summarizeFeedback([
      { ...baseEntry, id: "fb_1", signal: "reinforce", reasonCode: null, note: null },
      { ...baseEntry, id: "fb_2", signal: "reinforce", reasonCode: null, note: null },
      { ...baseEntry, id: "fb_3", signal: "reinforce", reasonCode: null, note: null },
      {
        ...baseEntry,
        id: "fb_4",
        signal: "correct",
        reasonCode: "missing_business_rule",
        note: "Check spend cap",
      },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({ signal: "reinforce", label: "Good call", count: 3 });
    expect(grouped[1]).toMatchObject({
      signal: "correct",
      label: "Needs change · A rule is missing · Check spend cap",
      count: 1,
    });
  });

  it("formats error sentences without duplicating terminal punctuation", async () => {
    const { formatSentence } = await import("./lib/format");
    expect(formatSentence("Authenticated human session required.")).toBe(
      "Authenticated human session required.",
    );
    expect(formatSentence("Authenticated human session required.  ")).toBe(
      "Authenticated human session required.",
    );
    expect(formatSentence("Could not load approvals")).toBe("Could not load approvals.");
    expect(formatSentence("Session expired!")).toBe("Session expired!");
    expect(formatSentence("   ")).toBe("");

    for (const file of ["src/app/requests/page.tsx", "src/app/activity/page.tsx"]) {
      const src = readFileSync(join(cockpitRoot, file), "utf8");
      expect(src, file).toContain("formatSentence(error)");
      expect(src, file).not.toContain("{error}.");
    }
  });

  it("keeps Cockpit UI pages free of em dashes, arrows, and robotic jargon", () => {
    for (const file of [
      "src/app/layout.tsx",
      "src/components/cockpit-frame.tsx",
      "src/app/requests/page.tsx",
      "src/app/activity/page.tsx",
      "src/app/brief/page.tsx",
      "src/app/ledger/page.tsx",
      "src/app/rules/page.tsx",
      "src/app/agents/page.tsx",
      "src/app/stops/page.tsx",
      "src/app/sign-in/sign-in-form.tsx",
      "src/lib/format.ts",
      "src/lib/impact-preview.ts",
    ]) {
      const src = readFileSync(join(cockpitRoot, file), "utf8");
      expect(src, file).not.toMatch(/[—–→…]/);
      expect(src, file).not.toMatch(/\(receipted\)|\(fail-closed\)|RL\/eval|cryptographic proof/i);
    }
  });
});

describe("Policy alerts", () => {
  it("distinguishes a denied proposal from an agent report against a deny rule", async () => {
    const { alertDescription } = await import("./lib/format");
    const blocked = makeAction({ status: "denied", policyReason: "policy_rule_denied" });
    expect(alertDescription(blocked)).toBe("Blocked by policy rule");
    expect(
      alertDescription({
        ...blocked,
        status: "recorded",
        attestation: "agent_reported",
        policyViolation: true,
      }),
    ).toBe(
      "The agent reported this action although a rule denied it. Action Ledger did not stop it.",
    );
  });
  it.each([
    ["kill_switch_active:org", "an organization stop was active"],
    ["kill_switch_active:agent", "an agent stop was active"],
    ["kill_switch_active:action", "a stop was active for this action"],
    ["policy_rule_denied", "a rule denied it"],
    ["policy_requires_approval", "a rule required a person's approval"],
    ["exceeds_max_amount_cap", "the amount exceeded the per-action limit"],
    ["exceeds_daily_spend_cap", "the amount exceeded the daily spending limit"],
    ["critical_risk_floor", "critical risk required approval"],
    ["caller_required_approval", "the caller requested approval"],
    ["invalid_daily_spend_total", "the daily spend check failed"],
    [
      "amount_required_for_capped_rule",
      "the amount needed to check the spending limit was missing",
    ],
    ["money_requires_explicit_caps", "required spending limits were missing"],
    ["invalid_amount_cents", "the amount was invalid"],
    ["invalid_policy_mode", "the rule was invalid"],
  ])("explains a report with %s in actions and receipts", async (policyReason, reason) => {
    const { alertDescription, humanizeReceiptDetails } = await import("./lib/format");
    const expected =
      "The agent reported this action although " + reason + ". Action Ledger did not stop it.";
    const a = makeAction({
      policyReason,
      status: "recorded",
      policyViolation: true,
      attestation: "agent_reported",
    });
    expect(alertDescription(a)).toBe(expected);
    expect(
      humanizeReceiptDetails("action.recorded", { policyViolation: true, policyReason }),
    ).toContain(expected);
  });
});

describe("Runtime upstream server proxy", () => {
  it("validates ACTION_LEDGER_SERVER_URL strictly as an http(s) origin", async () => {
    const { resolveUpstreamServerUrl } = await import("./lib/server-runtime");
    expect(resolveUpstreamServerUrl({})).toEqual({ configured: false });
    expect(resolveUpstreamServerUrl({ ACTION_LEDGER_SERVER_URL: "  " })).toEqual({
      configured: false,
    });
    expect(resolveUpstreamServerUrl({ ACTION_LEDGER_SERVER_URL: "http://server:4100" })).toEqual({
      configured: true,
      ok: true,
      origin: "http://server:4100",
    });
    expect(
      resolveUpstreamServerUrl({ ACTION_LEDGER_SERVER_URL: "https://api.example.com/" }),
    ).toEqual({
      configured: true,
      ok: true,
      origin: "https://api.example.com",
    });
    for (const bad of [
      "ftp://server:4100",
      "http://user:pass@server:4100",
      "http://server:4100/v1",
      "http://server:4100?a=1",
      "http://server:4100#frag",
      "not-a-url",
    ]) {
      expect(resolveUpstreamServerUrl({ ACTION_LEDGER_SERVER_URL: bad }), bad).toEqual({
        configured: true,
        ok: false,
      });
    }
  });

  it("proxies requests to ACTION_LEDGER_SERVER_URL and preserves Set-Cookie headers", async () => {
    const { handleActionLedgerRequest } = await import("./lib/server-runtime");
    const prevUrl = process.env["ACTION_LEDGER_SERVER_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      process.env["ACTION_LEDGER_SERVER_URL"] = "http://server:4100";
      const upstreamHeaders = new Headers({
        "content-type": "application/json",
        connection: "keep-alive",
      });
      upstreamHeaders.append("set-cookie", "a=1; Path=/; HttpOnly");
      upstreamHeaders.append("set-cookie", "b=2; Path=/; SameSite=Lax");
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, service: "action-ledger" }), {
          status: 200,
          headers: upstreamHeaders,
        }),
      );

      const res = await handleActionLedgerRequest(
        new Request("http://localhost:4111/health?check=1", {
          headers: { cookie: "sess=abc", host: "localhost:4111" },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, service: "action-ledger" });
      expect(res.headers.get("connection")).toBeNull();
      expect(res.headers.getSetCookie()).toEqual([
        "a=1; Path=/; HttpOnly",
        "b=2; Path=/; SameSite=Lax",
      ]);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
      expect(calledUrl).toBe("http://server:4100/health?check=1");
      const sentHeaders = calledInit?.headers as Headers;
      expect(sentHeaders.get("cookie")).toBe("sess=abc");
      expect(sentHeaders.get("host")).toBeNull();

      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      const postReq = new Request("http://localhost:4111/v1/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const postRes = await handleActionLedgerRequest(postReq);
      expect(postRes.status).toBe(200);
      const [, postInit] = fetchSpy.mock.calls[1]!;
      expect((postInit as RequestInit & { duplex?: string })?.duplex).toBe("half");
      expect(postInit?.body).toBe(postReq.body);

      fetchSpy.mockRejectedValueOnce(new TypeError("connect ECONNREFUSED"));
      const downRes = await handleActionLedgerRequest(new Request("http://localhost:4111/health"));
      expect(downRes.status).toBe(503);
      expect(downRes.headers.get("cache-control")).toBe("no-store");
      expect(((await downRes.json()) as { code: string }).code).toBe("upstream_server_unreachable");

      process.env["ACTION_LEDGER_SERVER_URL"] = "http://user:pass@server:4100";
      const invalidRes = await handleActionLedgerRequest(
        new Request("http://localhost:4111/health"),
      );
      expect(invalidRes.status).toBe(503);
      expect(((await invalidRes.json()) as { code: string }).code).toBe("upstream_server_invalid");
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl !== undefined) process.env["ACTION_LEDGER_SERVER_URL"] = prevUrl;
      else delete process.env["ACTION_LEDGER_SERVER_URL"];
    }
  });
});
