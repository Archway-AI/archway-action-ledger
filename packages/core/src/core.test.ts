import { describe, expect, it } from "vitest";
import {
  CanonicalizationError,
  DIGEST_DOMAINS,
  GENESIS_PREV_HASH,
  PolicyDocumentSchema,
  buildReceipt,
  canonicalDigest,
  canonicalize,
  deriveSubjectPepper,
  evaluateAutonomyTransition,
  evaluatePolicy,
  formatId,
  hashSubjectRef,
  isTypedId,
  newId,
  parseIdToUuid,
  signWarrant,
  uuidv7,
  verifyReceiptChain,
  verifyReceiptRecord,
  verifyWarrantToken,
} from "./index.ts";
import type { PolicyDocument } from "./index.ts";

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
  });

  it("matches independently computed golden v1 digest, warrant, and receipt vectors", () => {
    const payloadDigest = canonicalDigest(DIGEST_DOMAINS.actionPayload, {
      ticket: 42,
      action: "gorgias.note.add",
    });
    expect(payloadDigest).toBe("1218b95455fc689f25a2ce424d3bc93488aec3e1739e71bc2db024f4e7c172af");

    const warrant = signWarrant(
      {
        warrantId: "war_01test00000000000000000000",
        actionId: "act_01test00000000000000000000",
        orgId: "org_01",
        agentId: "agt_01",
        action: "gorgias.note.add",
        payloadSha256: payloadDigest,
        issuedAt: "2026-12-13T12:00:00.000Z",
        expiresAt: "2026-12-13T12:15:00.000Z",
      },
      "golden-vector-secret-at-least-32-bytes!!",
    );
    expect(warrant).toBe(
      "war_v1.eyJhY3Rpb24iOiJnb3JnaWFzLm5vdGUuYWRkIiwiYWN0aW9uSWQiOiJhY3RfMDF0ZXN0MDAwMDAwMDAwMDAwMDAwMDAwMDAiLCJhZ2VudElkIjoiYWd0XzAxIiwiZXhwaXJlc0F0IjoiMjAyNi0xMi0xM1QxMjoxNTowMC4wMDBaIiwiaXNzdWVkQXQiOiIyMDI2LTEyLTEzVDEyOjAwOjAwLjAwMFoiLCJvcmdJZCI6Im9yZ18wMSIsInBheWxvYWRTaGEyNTYiOiIxMjE4Yjk1NDU1ZmM2ODlmMjVhMmNlNDI0ZDNiYzkzNDg4YWVjM2UxNzM5ZTcxYmMyZGIwMjRmNGU3YzE3MmFmIiwid2FycmFudElkIjoid2FyXzAxdGVzdDAwMDAwMDAwMDAwMDAwMDAwMDAwIn0.eYtLqVhMG5uYQxV2GakSlvWWNZZNYlzms4x_8zCCRrA",
    );

    const receipt = buildReceipt({
      id: "rcpt_01test00000000000000000000",
      orgId: "org_01",
      seq: 1,
      verb: "action.proposed",
      actionId: "act_01test00000000000000000000",
      actorType: "agent",
      actorId: "agt_01",
      payloadSha256: payloadDigest,
      subjectRef: null,
      body: { action: "gorgias.note.add" },
      createdAt: "2026-12-13T12:00:00.000Z",
      prevHash: GENESIS_PREV_HASH,
    });
    expect(receipt.bodyDigest).toBe(
      "83913e165af803dc47e52c4c6103169660fac68d10baf613321b3e0b5005ebdb",
    );
    expect(receipt.hash).toBe("7bc9f0f191c7c891d61ebd773e6801b8257e32f4357bfeb4d2f79ba3a4c28282");
  });
});
