import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApprovalBlocks, escapeSlackMrkdwn, verifySlackSignature } from "./slack.ts";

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

  it("escapes untrusted mrkdwn links, mentions, and newlines in approval cards", () => {
    const escaped = escapeSlackMrkdwn("<!channel> <https://evil.test|Click>\n`code` *bold*");
    expect(escaped).not.toContain("<!channel>");
    expect(escaped).not.toContain("<https://");
    expect(escaped).not.toContain("\n");
    expect(escaped).toContain("&lt;!channel&gt;");

    const blocks = buildApprovalBlocks({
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
    });
    const mrkdwn = (blocks[1] as { text: { text: string } }).text.text;
    expect(mrkdwn).toContain("&lt;!here&gt;");
    expect(mrkdwn).not.toContain("<https://evil.test");
  });
});
