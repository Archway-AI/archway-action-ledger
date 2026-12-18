import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CanonicalizationError,
  DIGEST_DOMAINS,
  GENESIS_PREV_HASH,
  PolicyDocumentSchema,
  RecordActionInputSchema,
  RecordFeedbackInputSchema,
  UpdateOutcomeInputSchema,
  buildReceipt,
  canonicalDigest,
  canonicalize,
  deriveSubjectPepper,
  evaluateAutonomyTransition,
  evaluatePolicy,
  formatFeedbackAsMarkdown,
  formatId,
  hashSubjectRef,
  isTypedId,
  newId,
  parseIdToUuid,
  signWarrant,
  summarizeAgentAutonomy,
  uuidv7,
  verifyReceiptChain,
  verifyReceiptRecord,
  verifyWarrantToken,
} from "./index.ts";
import type { DigestDomain, PolicyDocument, ReceiptRecord, WarrantClaims } from "./index.ts";

describe("@archwayai/action-ledger-core", () => {
  it("canonicalizes deterministically and rejects lone surrogates & unsafe ints", () => {
    expect(canonicalize({ b: 2, a: [true, null, "hi"] })).toBe('{"a":[true,null,"hi"],"b":2}');
    expect(() => canonicalize({ bad: "\ud800" })).toThrow(CanonicalizationError);
    expect(() => canonicalize({ bad: -0 })).toThrow(CanonicalizationError);
    expect(() => canonicalize({ bad: Number.MAX_SAFE_INTEGER + 1 })).toThrow(CanonicalizationError);

    const d1 = canonicalDigest(DIGEST_DOMAINS.actionPayload, { x: 1, y: 2 });
    const d2 = canonicalDigest(DIGEST_DOMAINS.actionPayload, { y: 2, x: 1 });
    const d3 = canonicalDigest(DIGEST_DOMAINS.receiptBody, { x: 1, y: 2 });
    expect(d1).toBe(d2);
    expect(d1).not.toBe(d3);

    const pepper = deriveSubjectPepper("test-master-secret-at-least-32-bytes-long!!");
    const refA = hashSubjectRef("org_1", "customer@example.com", pepper);
    const refB = hashSubjectRef("org_2", "customer@example.com", pepper);
    const refOtherPepper = hashSubjectRef(
      "org_1",
      "customer@example.com",
      deriveSubjectPepper("other-master-secret-at-least-32-bytes-long!"),
    );
    expect(refA).toMatch(/^subj_[0-9a-f]{32}$/);
    expect(refA).not.toBe(refB);
    expect(refA).not.toBe(refOtherPepper);
    expect(refA).not.toContain("customer");
  });

  it("round-trips typed UUIDv7 IDs preserving monotonic order", () => {
    const u1 = uuidv7(1_765_000_000_000);
    const u2 = uuidv7(1_765_000_000_001);
    const id1 = formatId("action", u1);
    const id2 = formatId("action", u2);
    expect(isTypedId("action", id1)).toBe(true);
    expect(isTypedId("org", id1)).toBe(false);
    expect(parseIdToUuid("action", id1)).toBe(u1);
    expect(parseIdToUuid("action", u1)).toBe(u1);
    expect(id1 < id2).toBe(true);
  });

  it("enforces fail-closed policy floors, money caps, and instant kill switches", () => {
    const policy: PolicyDocument = {
      version: 1,
      rules: [
        { action: "gorgias.note.add", mode: "auto" },
        {
          action: "shopify.refund.*",
          mode: "auto",
          maxAmountCents: 5000,
          dailyCapCents: 20_000,
        },
        { action: "shopify.refund.uncapped", mode: "auto" },
        { action: "email.broadcast.*", mode: "require_approval" },
        { action: "danger.drop", mode: "deny" },
      ],
    };

    // Exact match non-money auto
    expect(
      evaluatePolicy({
        action: "gorgias.note.add",
        risk: "standard",
        agentId: "agt_1",
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).decision,
    ).toBe("auto");

    // Unmatched action fails closed to require_approval
    expect(
      evaluatePolicy({
        action: "unknown.mutation",
        risk: "low",
        agentId: "agt_1",
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).decision,
    ).toBe("require_approval");

    // Critical risk floor overrides auto
    expect(
      evaluatePolicy({
        action: "gorgias.note.add",
        risk: "critical",
        agentId: "agt_1",
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).decision,
    ).toBe("require_approval");

    // Money within caps auto-allows; over per-action or daily cap requires approval; uncapped requires approval
    expect(
      evaluatePolicy({
        action: "shopify.refund.create",
        risk: "standard",
        agentId: "agt_1",
        amountCents: 4500,
        dailyAutoSpendCents: 10_000,
        policy,
        activeSwitches: [],
      }).decision,
    ).toBe("auto");

    expect(
      evaluatePolicy({
        action: "shopify.refund.create",
        risk: "standard",
        agentId: "agt_1",
        amountCents: 5001,
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).reason,
    ).toBe("exceeds_max_amount_cap");

    expect(
      evaluatePolicy({
        action: "shopify.refund.create",
        risk: "standard",
        agentId: "agt_1",
        amountCents: 4000,
        dailyAutoSpendCents: 17_000,
        policy,
        activeSwitches: [],
      }).reason,
    ).toBe("exceeds_daily_spend_cap");

    expect(
      evaluatePolicy({
        action: "shopify.refund.uncapped",
        risk: "standard",
        agentId: "agt_1",
        amountCents: 100,
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).reason,
    ).toBe("money_requires_explicit_caps");

    // Omitting amountCents on a capped money rule fails closed to require_approval
    expect(
      evaluatePolicy({
        action: "shopify.refund.create",
        risk: "standard",
        agentId: "agt_1",
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).reason,
    ).toBe("amount_required_for_capped_rule");

    // Duplicate rule patterns are rejected by schema AND tie-break strictly toward deny/require_approval
    expect(
      PolicyDocumentSchema.safeParse({
        version: 1,
        rules: [
          { action: "gorgias.note.add", mode: "auto" },
          { action: "gorgias.note.add", mode: "deny" },
        ],
      }).success,
    ).toBe(false);
    expect(
      evaluatePolicy({
        action: "gorgias.note.add",
        risk: "low",
        agentId: "agt_1",
        dailyAutoSpendCents: 0,
        policy: {
          version: 1,
          rules: [
            { action: "gorgias.note.add", mode: "auto" },
            { action: "gorgias.note.add", mode: "deny" },
          ],
        },
        activeSwitches: [],
      }).decision,
    ).toBe("deny");

    // Caller-forced requireApproval tightens auto -> require_approval (never loosens deny)
    expect(
      evaluatePolicy({
        action: "gorgias.note.add",
        risk: "low",
        agentId: "agt_1",
        requireApproval: true,
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }),
    ).toMatchObject({ decision: "require_approval", reason: "caller_required_approval" });

    expect(
      evaluatePolicy({
        action: "danger.drop",
        risk: "low",
        agentId: "agt_1",
        requireApproval: true,
        dailyAutoSpendCents: 0,
        policy,
        activeSwitches: [],
      }).decision,
    ).toBe("deny");

    // Kill switch overrides everything
    const killed = evaluatePolicy({
      action: "gorgias.note.add",
      risk: "low",
      agentId: "agt_1",
      dailyAutoSpendCents: 0,
      policy,
      activeSwitches: [{ id: "sw_1", scope: "action", target: "gorgias.*", reason: "incident" }],
    });
    expect(killed.decision).toBe("deny");
    expect(killed.blockingSwitchId).toBe("sw_1");
  });

  it("signs and verifies single-use execution warrants and rejects forgery/expiry/mismatches", () => {
    const secret = "test-warrant-secret-at-least-32-bytes-long!!";
    const digest = canonicalDigest(DIGEST_DOMAINS.actionPayload, { ticket: 42 });
    const token = signWarrant(
      {
        warrantId: newId("warrant"),
        actionId: "act_1",
        orgId: "org_1",
        agentId: "agt_1",
        action: "gorgias.note.add",
        payloadSha256: digest,
        issuedAt: "2026-12-12T10:00:00.000Z",
        expiresAt: "2026-12-12T10:15:00.000Z",
      },
      secret,
    );

    const ok = verifyWarrantToken(token, secret, {
      now: new Date("2026-12-12T10:05:00.000Z"),
      expectedOrgId: "org_1",
      expectedActionId: "act_1",
      expectedAgentId: "agt_1",
      expectedPayloadSha256: digest,
    });
    expect(ok.ok).toBe(true);

    // Empty-string expected bindings fail closed (never skipped via falsiness)
    expect(
      verifyWarrantToken(token, secret, {
        now: new Date("2026-12-12T10:05:00.000Z"),
        expectedOrgId: "",
      }),
    ).toEqual({ ok: false, reason: "org_mismatch" });
    expect(
      verifyWarrantToken(token, secret, {
        now: new Date("2026-12-12T10:05:00.000Z"),
        expectedAgentId: "agt_other",
      }),
    ).toEqual({ ok: false, reason: "agent_id_mismatch" });

    // Expired
    expect(
      verifyWarrantToken(token, secret, { now: new Date("2026-12-12T10:16:00.000Z") }),
    ).toEqual({ ok: false, reason: "warrant_expired" });

    // Tampered signature
    expect(verifyWarrantToken(`${token.slice(0, -1)}X`, secret)).toEqual({
      ok: false,
      reason: "invalid_signature",
    });

    // Wrong payload digest
    expect(
      verifyWarrantToken(token, secret, {
        now: new Date("2026-12-12T10:05:00.000Z"),
        expectedPayloadSha256: "f".repeat(64),
      }),
    ).toEqual({ ok: false, reason: "payload_digest_mismatch" });
  });

  it("builds and verifies hash-chained receipts offline and detects tampering", () => {
    const pepper = deriveSubjectPepper("test-master-secret-at-least-32-bytes-long!!");
    const payloadSha256 = canonicalDigest(DIGEST_DOMAINS.actionPayload, { ticket: 99 });
    const r1 = buildReceipt({
      id: newId("receipt"),
      orgId: "org_1",
      seq: 1,
      verb: "action.proposed",
      actionId: "act_1",
      actorType: "agent",
      actorId: "agt_cx",
      payloadSha256,
      subjectRef: hashSubjectRef("org_1", "ticket:99", pepper),
      body: { action: "gorgias.note.add" },
      createdAt: "2026-12-12T10:00:00.000Z",
      prevHash: GENESIS_PREV_HASH,
    });
    const r2 = buildReceipt({
      id: newId("receipt"),
      orgId: "org_1",
      seq: 2,
      verb: "action.succeeded",
      actionId: "act_1",
      actorType: "agent",
      actorId: "agt_cx",
      payloadSha256,
      subjectRef: r1.subjectRef,
      body: { providerRef: "gorgias_msg_123" },
      createdAt: "2026-12-12T10:01:00.000Z",
      prevHash: r1.hash,
    });

    const verified = verifyReceiptChain([r1, r2], { expectedOrgId: "org_1" });
    expect(verified.ok).toBe(true);
    expect(verified.headSeq).toBe(2);
    expect(verified.headHash).toBe(r2.hash);

    // Tamper body of r1
    const tampered = [{ ...r1, body: { action: "gorgias.refund" } }, r2];
    const bad = verifyReceiptChain(tampered);
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.reason === "body_digest_mismatch")).toBe(true);

    // Tamper receipt id (committed inside envelope hash)
    expect(verifyReceiptRecord({ ...r1, id: newId("receipt") }).ok).toBe(false);
    expect(verifyReceiptRecord(r1).ok).toBe(true);

    // Drop r1 (sequence gap)
    const gap = verifyReceiptChain([r2]);
    expect(gap.ok).toBe(false);
    expect(gap.errors.some((e) => e.reason === "seq_gap:expected_1")).toBe(true);
  });

  it("evaluates autonomy ladder graduation and auto-demotion rules", () => {
    expect(
      evaluateAutonomyTransition({
        currentRung: "human_approved",
        cleanApprovals: 10,
        edits: 0,
        penalizedDeclines: 0,
        rollbacks: 0,
      }),
    ).toEqual({
      nextRung: "policy_autonomous_capped",
      requiresHumanSignoff: true,
      reason: "eligible_for_graduation",
    });

    expect(
      evaluateAutonomyTransition({
        currentRung: "policy_autonomous_capped",
        cleanApprovals: 20,
        edits: 0,
        penalizedDeclines: 0,
        rollbacks: 1,
      }).nextRung,
    ).toBe("auto_demoted");

    const summary = summarizeAgentAutonomy({
      agentId: "agt_cx",
      agentName: "CX Helper",
      action: "gorgias.note.add",
      currentRung: "human_approved",
      totalActions: 14,
      cleanApprovals: 7,
      reinforcements: 4,
      directions: 0,
      penalizedCorrections: 0,
      rollbacks: 0,
    });
    expect(summary.totalActions).toBe(14);
    expect(summary.cleanRatePct).toBe(100);
    expect(summary.verdict.nextRung).toBe("policy_autonomous_capped");
    expect(summary.verdict.requiresHumanSignoff).toBe(true);

    const unreviewed = summarizeAgentAutonomy({
      agentId: "agt_cx",
      agentName: null,
      action: "gorgias.tag.add",
      currentRung: "shadow",
      totalActions: 5,
      cleanApprovals: 0,
      reinforcements: 0,
      directions: 0,
      penalizedCorrections: 0,
      rollbacks: 0,
    });
    expect(unreviewed.cleanRatePct).toBeNull();
  });

  it("validates hook record, outcome, optional-reason feedback schemas and passive markdown", () => {
    expect(isTypedId("feedback", newId("feedback"))).toBe(true);

    const rec = RecordActionInputSchema.parse({
      action: "gorgias.reply.send",
      target: "ticket:48291",
      input: { template: "delay_apology" },
      rationale: "Order delayed 5 days; followed replacement SLA.",
      trace: {
        provider: "eve",
        traceId: "tr_1",
        spanId: "sp_1",
        url: "https://traces.example.com/1",
      },
      outcome: { status: "succeeded", summary: "Sent reply", metrics: { latencyMs: 420 } },
    });
    expect(rec.risk).toBe("standard");
    expect(rec.trace?.provider).toBe("eve");

    // Reject javascript: URLs in trace pointers
    expect(
      RecordActionInputSchema.safeParse({
        action: "gorgias.reply.send",
        target: "ticket:1",
        input: {},
        trace: { url: "javascript:alert(1)" },
      }).success,
    ).toBe(false);

    // Feedback reasonCode & note are strictly optional (1-click frictionless coaching)
    expect(RecordFeedbackInputSchema.safeParse({ signal: "reinforce" }).success).toBe(true);
    expect(RecordFeedbackInputSchema.safeParse({ signal: "correct" }).success).toBe(true);
    expect(
      RecordFeedbackInputSchema.safeParse({
        signal: "correct",
        reasonCode: "wrong_tone_or_creative",
        note: "Keep refund confirmations concise and under 3 sentences.",
      }).success,
    ).toBe(true);

    expect(
      UpdateOutcomeInputSchema.safeParse({
        status: "positive",
        summary: "Customer replied 5/5 CSAT",
        metrics: { csat: 5, reopened: false },
      }).success,
    ).toBe(true);

    const md = formatFeedbackAsMarkdown([
      {
        action: "gorgias.reply.send",
        signal: "correct",
        reasonCode: "wrong_tone_or_creative",
        note: "Keep apology replies concise.\nAvoid legal jargon.",
        rationale: null,
        createdAt: "2026-12-18T12:00:00.000Z",
      },
      {
        action: "shopify.refund.create",
        signal: "reinforce",
        reasonCode: "great_judgment",
        note: "Good call escalating high-value damage claim.",
        rationale: null,
        createdAt: "2026-12-18T12:05:00.000Z",
      },
    ]);
    expect(md).toContain("## Corrections (avoid repeating)");
    expect(md).toContain(
      "`gorgias.reply.send` [wrong_tone_or_creative]: Keep apology replies concise. Avoid legal jargon.",
    );
    expect(md).toContain("## Reinforced (keep doing)");
  });

  it("matches language-agnostic conformance/v1/vectors.json byte-for-byte", () => {
    const vectorsPath = resolve(import.meta.dirname, "../../../conformance/v1/vectors.json");
    const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
      genesisPrevHash: string;
      canonicalDigests: Array<{
        name: string;
        domain: DigestDomain;
        input: unknown;
        expectedCanonical: string;
        expectedSha256: string;
      }>;
      subjectRefs: {
        masterSecret: string;
        expectedPepper: string;
        cases: Array<{ orgId: string; rawSubject: string; expectedSubjectRef: string }>;
      };
      warrants: {
        secret: string;
        valid: { claims: WarrantClaims; expectedToken: string; verifyNow: string };
        invalidCases: Array<{
          name: string;
          token: string;
          now: string;
          expectedOrgId?: string;
          expectedAgentId?: string;
          expectedPayloadSha256?: string;
          expectedReason: string;
        }>;
      };
      receiptChains: {
        valid: {
          orgId: string;
          expectedHeadSeq: number;
          expectedHeadHash: string;
          receipts: ReceiptRecord[];
        };
        invalidCases: Array<{
          name: string;
          expectedReason: string;
          receipts: ReceiptRecord[];
        }>;
      };
    };

    expect(vectors.genesisPrevHash).toBe(GENESIS_PREV_HASH);

    for (const c of vectors.canonicalDigests) {
      expect(canonicalize(c.input), c.name).toBe(c.expectedCanonical);
      expect(canonicalDigest(c.domain, c.input), c.name).toBe(c.expectedSha256);
    }

    const pepper = deriveSubjectPepper(vectors.subjectRefs.masterSecret);
    expect(pepper).toBe(vectors.subjectRefs.expectedPepper);
    for (const c of vectors.subjectRefs.cases) {
      expect(hashSubjectRef(c.orgId, c.rawSubject, pepper)).toBe(c.expectedSubjectRef);
    }

    const validWarrant = vectors.warrants.valid;
    const signed = signWarrant(validWarrant.claims, vectors.warrants.secret);
    expect(signed).toBe(validWarrant.expectedToken);
    expect(
      verifyWarrantToken(signed, vectors.warrants.secret, {
        now: new Date(validWarrant.verifyNow),
        expectedOrgId: validWarrant.claims.orgId,
        expectedAgentId: validWarrant.claims.agentId,
        expectedPayloadSha256: validWarrant.claims.payloadSha256,
      }),
    ).toEqual({ ok: true, claims: validWarrant.claims });
    for (const bad of vectors.warrants.invalidCases) {
      const res = verifyWarrantToken(bad.token, vectors.warrants.secret, {
        now: new Date(bad.now),
        ...(bad.expectedOrgId !== undefined ? { expectedOrgId: bad.expectedOrgId } : {}),
        ...(bad.expectedAgentId !== undefined ? { expectedAgentId: bad.expectedAgentId } : {}),
        ...(bad.expectedPayloadSha256 !== undefined
          ? { expectedPayloadSha256: bad.expectedPayloadSha256 }
          : {}),
      });
      expect(res, bad.name).toEqual({ ok: false, reason: bad.expectedReason });
    }

    const validChain = vectors.receiptChains.valid;
    for (const r of validChain.receipts) {
      const rebuilt = buildReceipt({
        id: r.id,
        orgId: r.orgId,
        seq: r.seq,
        verb: r.verb,
        actionId: r.actionId,
        actorType: r.actorType,
        actorId: r.actorId,
        payloadSha256: r.payloadSha256,
        subjectRef: r.subjectRef,
        body: r.body,
        createdAt: r.createdAt,
        prevHash: r.prevHash,
      });
      expect(rebuilt).toEqual(r);
    }
    const chainCheck = verifyReceiptChain(validChain.receipts, {
      expectedOrgId: validChain.orgId,
    });
    expect(chainCheck.ok).toBe(true);
    expect(chainCheck.headSeq).toBe(validChain.expectedHeadSeq);
    expect(chainCheck.headHash).toBe(validChain.expectedHeadHash);

    for (const bad of vectors.receiptChains.invalidCases) {
      const res = verifyReceiptChain(bad.receipts);
      expect(res.ok, bad.name).toBe(false);
      expect(
        res.errors.some((e) => e.reason === bad.expectedReason),
        bad.name,
      ).toBe(true);
    }
  });
});
