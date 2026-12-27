import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildFrozenBlocks,
  buildApprovalBlocks,
  escapeSlackMrkdwn,
  verifySlackSignature,
} from "./slack.ts";

describe("Slack Model D signature verification", () => {
  const secret = "slack-test-signing-secret-1234567890";
  const rawBody = "payload=%7B%22type%22%3A%22block_actions%22%7D";
  const ts = 1_765_000_000;
  const validSig = `v0=${createHmac("sha256", secret).update(`v0:${ts}:${rawBody}`, "utf8").digest("hex")}`;

  it("accepts valid signature inside 300s window", () => {
    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: String(ts),
        signatureHeader: validSig,
        rawBody,
        nowSeconds: ts + 60,
      }),
    ).toEqual({ ok: true });
  });

  it("fails closed when secret is unset, signature tampered, or timestamp replayed", () => {
    expect(
      verifySlackSignature({
        signingSecret: undefined,
        timestampHeader: String(ts),
        signatureHeader: validSig,
        rawBody,
        nowSeconds: ts,
      }).ok,
    ).toBe(false);

    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: String(ts),
        signatureHeader: `${validSig.slice(0, -1)}0`,
        rawBody,
        nowSeconds: ts,
      }).ok,
    ).toBe(false);

    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: String(ts),
        signatureHeader: validSig,
        rawBody,
        nowSeconds: ts + 301,
      }),
    ).toEqual({ ok: false, reason: "slack_timestamp_out_of_window" });
  });

  const action = {
    id: "act_1",
    orgId: "org_1",
    action: "gorgias.note.add",
    target: "ticket:<42>",
    input: {},
    payloadSha256: "a".repeat(64),
    subjectRef: null,
    risk: "standard",
    amountCents: null,
    currency: null,
    summary: "<!here> <https://evil.test|phish>",
    rationale: null,
    attestation: "warrant_governed",
    trace: null,
    outcome: null,
    policyViolation: false,
    agentId: "agt_1",
    agentName: "bot`fake",
    runId: null,
    status: "pending_approval",
    policyReason: "policy_requires_approval",
    expiresAt: "2026-12-12T20:00:00.000Z",
    createdAt: "2026-12-12T19:00:00.000Z",
    updatedAt: "2026-12-12T19:00:00.000Z",
    approvalUrl: "http://localhost:4101/requests?org=org_1&action=act_1",
  } as const;
  it.each([
    ["JPY", "1005"],
    ["USD", "$10.05"],
    ["KWD", "1.005"],
  ])("shows %s minor units accurately in the approval message", (currency, expected) => {
    const blocks = buildApprovalBlocks({ ...action, amountCents: 1005, currency });
    expect(JSON.stringify(blocks)).toContain(
      currency === "USD" ? expected : expected + " " + currency,
    );
  });

  it.each([
    ["refund.partial", "Refund"],
    ["capture.partial", "Capture"],
    ["order.cancel", "Order cancel"],
    ["shopify.payment.capture.partial", "Shopify payment capture"],
  ])("names %s without losing its exact code", (key, title) => {
    const blocks = buildApprovalBlocks({ ...action, action: key });
    expect(blocks[0]?.text?.text).toBe("Approval needed · " + title);
    expect(blocks[1]?.text?.text).toContain("\n`" + key + "`\n");
  });
  it("keeps raw identifiers in code alongside the readable approval title", () => {
    const refund = {
      ...action,
      action: "refund",
      target: "Order 481",
      amountCents: 5200,
      currency: "USD",
    };
    expect(buildApprovalBlocks(refund)[0]?.text?.text).toBe("Approval needed · Refund");
    for (const key of ["refund.partial", "refund_partial"]) {
      const request = { ...refund, action: key, summary: "Refund items" };
      expect(buildApprovalBlocks(request)[1]?.text?.text).toContain("\n`" + key + "`\nOrder 481 ·");
      expect(
        buildFrozenBlocks({ action: request, verdict: "approve", approverLabel: "Sam" })[0]?.text
          .text,
      ).toContain("`" + key + "` · `Order 481`");
    }
    expect(JSON.stringify(buildApprovalBlocks(refund))).toContain("$52.00");
    expect(
      buildFrozenBlocks({ action: refund, verdict: "approve", approverLabel: "Sam" })[0]?.text.text,
    ).toContain("`refund` · `Order 481`");
  });
  it.each(["XYZ", "BAD!"])("keeps the raw amount for unknown currency %s", (currency) => {
    const blocks = buildApprovalBlocks({ ...action, amountCents: 1005, currency });
    expect(JSON.stringify(blocks[1])).toContain(`1005 ${currency} in the smallest unit`);
  });

  it("says when the amount has no currency", () => {
    expect(JSON.stringify(buildApprovalBlocks({ ...action, amountCents: 1005 })[1])).toContain(
      "1005 in the smallest unit, currency not set",
    );
  });
  it("escapes untrusted mrkdwn links, mentions, and newlines in approval cards", () => {
    const escaped = escapeSlackMrkdwn("<!channel> <https://evil.test|Click>\n`code` *bold*");
    expect(escaped).not.toContain("<!channel>");
    expect(escaped).not.toContain("<https://");
    expect(escaped).not.toContain("\n");
    expect(escaped).toContain("&lt;!channel&gt;");

    const blocks = buildApprovalBlocks(action);
    expect(blocks[2]?.elements?.[1]).toMatchObject({ action_id: "archway_decline" });
    expect(blocks[2]?.elements?.[1]).not.toHaveProperty("style");
    const frozen = buildFrozenBlocks({
      action,
      verdict: "decline",
      approverLabel: "Reviewer",
      declineReason: "wrong_judgment",
    });
    expect(frozen[0]?.text.text).toContain("Wrong choice");
    expect(frozen[0]?.text.text).toContain(action.approvalUrl + "|Inspect receipt");
    const mrkdwn = (blocks[1] as { text: { text: string } }).text.text;
    expect(mrkdwn).toContain("&lt;!here&gt;");
    expect(mrkdwn).not.toContain("<https://evil.test");
  });
});
