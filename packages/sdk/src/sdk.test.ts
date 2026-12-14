import {
  DIGEST_DOMAINS,
  GENESIS_PREV_HASH,
  buildReceipt,
  canonicalDigest,
  newId,
} from "@archwayai/action-ledger-core";
import { describe, expect, it, vi } from "vitest";
import { governedTool } from "./ai-sdk.ts";
import { createActionLedger } from "./client.ts";
import { handleMcpRequest } from "./mcp.ts";

describe("@archwayai/action-ledger", () => {
  it("governs an auto-approved action via ledger.govern() and verifies warrant before side effect", async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      if (url.endsWith("/v1/actions")) {
        return new Response(
          JSON.stringify({
            action: {
              id: "act_1",
              orgId: "org_1",
              action: "gorgias.note.add",
              target: "ticket:42",
              payloadSha256: "a".repeat(64),
              subjectRef: null,
              risk: "standard",
              status: "approved",
              policyReason: "policy_auto_allowed",
              approvalUrl: "http://localhost:4101/requests?action=act_1",
              expiresAt: "2026-12-12T20:00:00.000Z",
            },
            warrant: "war_v1.payload.sig",
            receipt: { id: "rcpt_1", seq: 1, hash: "b".repeat(64) },
            replayed: false,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/warrants/verify")) {
        return new Response(JSON.stringify({ ok: true, actionId: "act_1", warrantId: "war_1" }), {
          status: 200,
        });
      }
      if (url.endsWith("/v1/actions/act_1/complete")) {
        return new Response(
          JSON.stringify({
            action: { id: "act_1", status: "succeeded" },
            receipt: { id: "rcpt_2", seq: 2, hash: "c".repeat(64) },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const ledger = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: mockFetch,
    });
    const sideEffect = vi.fn(async (w: { token: string }) => ({
      messageId: `msg_${w.token.slice(0, 6)}`,
    }));

    const out = await ledger.govern(
      { action: "gorgias.note.add", target: "ticket:42", risk: "standard", input: { body: "Hi" } },
      sideEffect,
    );

    expect(out.status).toBe("succeeded");
    expect(sideEffect).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "POST /v1/actions",
      "POST /v1/warrants/verify",
      "POST /v1/actions/act_1/complete",
    ]);
  });

  it("pauses cleanly in governedTool() for Vercel AI SDK / eve when human approval is needed", async () => {
    const mockFetch: typeof fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            action: {
              id: "act_refund_1",
              orgId: "org_1",
              action: "shopify.refund.create",
              target: "order:555",
              payloadSha256: "d".repeat(64),
              subjectRef: null,
              risk: "high",
              status: "pending_approval",
              policyReason: "exceeds_max_amount_cap",
              approvalUrl: "http://localhost:4101/requests?action=act_refund_1",
              expiresAt: "2026-12-12T20:00:00.000Z",
            },
            receipt: { id: "rcpt_1", seq: 1, hash: "e".repeat(64) },
            replayed: false,
          }),
          { status: 202 },
        ),
    ) as unknown as typeof fetch;

    const ledger = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: mockFetch,
    });
    const rawExec = vi.fn(async () => ({ refunded: true }));
    const refundTool = governedTool(
      { description: "Refund a Shopify order", execute: rawExec },
      {
        ledger,
        action: "shopify.refund.create",
        risk: "high",
        agentName: "eve-cx-agent",
        target: (i: { orderId: string; amountCents: number }) => `order:${i.orderId}`,
        amountCents: (i) => i.amountCents,
      },
    );

    const out = await refundTool.execute({ orderId: "555", amountCents: 12000 });
    expect(out.governed).toBe("pending_approval");
    expect(rawExec).not.toHaveBeenCalled();
  });

  it("exposes strictly agent-safe MCP tools (no approve/decide tool) and verifies filtered receipts offline", async () => {
    const payloadSha256 = canonicalDigest(DIGEST_DOMAINS.actionPayload, { ok: true });
    const r1 = buildReceipt({
      id: newId("receipt"),
      orgId: "org_1",
      seq: 1,
      verb: "policy.updated",
      actionId: null,
      actorType: "human",
      actorId: "u_1",
      payloadSha256: null,
      subjectRef: null,
      body: { policyVersion: 1 },
      createdAt: "2026-12-12T10:00:00.000Z",
      prevHash: GENESIS_PREV_HASH,
    });
    const r2 = buildReceipt({
      id: newId("receipt"),
      orgId: "org_1",
      seq: 2,
      verb: "action.proposed",
      actionId: "act_filtered",
      actorType: "agent",
      actorId: "agt_1",
      payloadSha256,
      subjectRef: null,
      body: { action: "gorgias.note.add" },
      createdAt: "2026-12-12T10:01:00.000Z",
      prevHash: r1.hash,
    });

    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          receipts: [r2],
          verification: {
            ok: true,
            count: 2,
            orgId: "org_1",
            headSeq: 2,
            headHash: r2.hash,
            errors: [],
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const ledger = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: mockFetch,
    });
    const list = await handleMcpRequest(ledger, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list).not.toBeNull();
    const names = (list!.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toContain("action_ledger_propose");
    expect(names.some((n) => n.includes("approve") || n.includes("decide"))).toBe(false);

    // MCP ping & notifications/initialized behavior for stdio clients
    expect(await handleMcpRequest(ledger, { jsonrpc: "2.0", id: 9, method: "ping" })).toEqual({
      jsonrpc: "2.0",
      id: 9,
      result: {},
    });
    expect(
      await handleMcpRequest(ledger, { jsonrpc: "2.0", method: "notifications/initialized" }),
    ).toBeNull();

    // Filtered by actionId (starts at seq=2, non-contiguous) must verify individual receipt hashes offline
    const filtered = await handleMcpRequest(ledger, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "action_ledger_receipts", arguments: { actionId: "act_filtered" } },
    });
    expect(filtered).not.toBeNull();
    const parsed = JSON.parse(
      (filtered!.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { offlineVerified: boolean };
    expect(parsed.offlineVerified).toBe(true);
  });

  it("reports outcome='unknown' if side effect throws without throwing away accountability", async () => {
    const outcomes: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/actions")) {
        return new Response(
          JSON.stringify({
            action: {
              id: "act_err",
              orgId: "org_1",
              action: "gorgias.note.add",
              target: "ticket:99",
              payloadSha256: "a".repeat(64),
              subjectRef: null,
              risk: "standard",
              status: "approved",
              policyReason: "policy_auto_allowed",
              approvalUrl: "http://localhost:4101/requests?action=act_err",
              expiresAt: "2026-12-12T20:00:00.000Z",
            },
            warrant: "war_v1.payload.sig",
            receipt: { id: "rcpt_1", seq: 1, hash: "b".repeat(64) },
            replayed: false,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/warrants/verify")) {
        return new Response(JSON.stringify({ ok: true, actionId: "act_err", warrantId: "war_1" }), {
          status: 200,
        });
      }
      if (url.endsWith("/v1/actions/act_err/complete")) {
        const body = JSON.parse(String(init?.body)) as { outcome: string };
        outcomes.push(body.outcome);
        return new Response(
          JSON.stringify({
            action: { id: "act_err", status: "outcome_unknown" },
            receipt: { id: "rcpt_2", seq: 2, hash: "c".repeat(64) },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const ledger = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: mockFetch,
    });
    await expect(
      ledger.govern(
        { action: "gorgias.note.add", target: "ticket:99", risk: "standard", input: { body: "x" } },
        async () => {
          throw new Error("Upstream 504 timeout");
        },
      ),
    ).rejects.toThrow(/Upstream 504 timeout/);
    expect(outcomes).toEqual(["unknown"]);
  });

  it("handles non-JSON 502 proxy errors cleanly and supports dryRun preview()", async () => {
    const htmlFetch: typeof fetch = vi.fn(
      async () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
    ) as unknown as typeof fetch;
    const ledgerErr = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: htmlFetch,
    });
    await expect(
      ledgerErr.propose({
        action: "linear.issue.addComment",
        target: "issue:1",
        risk: "low",
        input: {},
      }),
    ).rejects.toMatchObject({
      status: 502,
      refusal: { code: "upstream_non_json", retryable: true },
    });

    // Ordinary HTTP 403 refusals (e.g. insufficient_scope) throw ActionLedgerRefusalError, never TypeError
    const forbiddenFetch: typeof fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: "insufficient_scope",
            message: "API key lacks required scope 'actions:write'.",
            retryable: false,
            next_action: "Mint an API key with actions:write.",
          }),
          { status: 403 },
        ),
    ) as unknown as typeof fetch;
    const ledger403 = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: forbiddenFetch,
    });
    await expect(
      ledger403.govern(
        { action: "linear.issue.addComment", target: "issue:1", risk: "low", input: {} },
        async () => ({ ok: true }),
      ),
    ).rejects.toMatchObject({
      name: "ActionLedgerRefusalError",
      status: 403,
      refusal: { code: "insufficient_scope" },
    });

    // TimeoutError and Node fetch-failed (cause.code=ECONNRESET) both classify as outcome='unknown'
    const ambiguousOutcomes: string[] = [];
    const ambFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/actions")) {
        return new Response(
          JSON.stringify({
            action: {
              id: "act_amb",
              orgId: "org_1",
              action: "gorgias.note.add",
              target: "ticket:100",
              payloadSha256: "a".repeat(64),
              subjectRef: null,
              risk: "standard",
              status: "approved",
              policyReason: "policy_auto_allowed",
              approvalUrl: "http://localhost:4101/requests?action=act_amb",
              expiresAt: "2026-12-12T20:00:00.000Z",
            },
            warrant: "war_v1.payload.sig",
            receipt: { id: "rcpt_1", seq: 1, hash: "b".repeat(64) },
            replayed: false,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/warrants/verify")) {
        return new Response(JSON.stringify({ ok: true, actionId: "act_amb", warrantId: "war_1" }), {
          status: 200,
        });
      }
      if (url.endsWith("/v1/actions/act_amb/complete")) {
        ambiguousOutcomes.push((JSON.parse(String(init?.body)) as { outcome: string }).outcome);
        return new Response(
          JSON.stringify({
            action: { id: "act_amb", status: "outcome_unknown" },
            receipt: { id: "rcpt_2" },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as unknown as typeof fetch;
    const ledgerAmb = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: ambFetch,
    });
    const timeoutErr = new Error("The operation timed out");
    timeoutErr.name = "TimeoutError";
    await expect(
      ledgerAmb.govern(
        { action: "gorgias.note.add", target: "ticket:100", risk: "standard", input: {} },
        async () => {
          throw timeoutErr;
        },
      ),
    ).rejects.toThrow(/The operation timed out/);
    const fetchFailedErr = new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    await expect(
      ledgerAmb.govern(
        { action: "gorgias.note.add", target: "ticket:100", risk: "standard", input: {} },
        async () => {
          throw fetchFailedErr;
        },
      ),
    ).rejects.toThrow(/fetch failed/);
    await expect(
      ledgerAmb.govern(
        { action: "gorgias.note.add", target: "ticket:100", risk: "standard", input: {} },
        async () => {
          throw Object.assign(new Error("write closed"), { code: "EPIPE" });
        },
      ),
    ).rejects.toThrow(/write closed/);
    await expect(
      ledgerAmb.govern(
        { action: "gorgias.note.add", target: "ticket:100", risk: "standard", input: {} },
        async () => {
          throw Object.assign(new Error("gateway error"), { status: 504 });
        },
      ),
    ).rejects.toThrow(/gateway error/);
    expect(ambiguousOutcomes).toEqual(["unknown", "unknown", "unknown", "unknown"]);

    // exportAllReceipts() paginates across multiple pages via afterSeq without truncating
    const pagesFetch: typeof fetch = vi.fn(async (input) => {
      const u = new URL(String(input));
      const afterSeq = Number(u.searchParams.get("afterSeq") ?? "0");
      const pageReceipts =
        afterSeq === 0
          ? [
              { id: "rcpt_1", seq: 1, hash: "a".repeat(64) },
              { id: "rcpt_2", seq: 2, hash: "b".repeat(64) },
            ]
          : afterSeq === 2
            ? [{ id: "rcpt_3", seq: 3, hash: "c".repeat(64) }]
            : [];
      return new Response(
        JSON.stringify({
          receipts: pageReceipts,
          verification: {
            ok: true,
            count: 3,
            orgId: "org_1",
            headSeq: 3,
            headHash: "c".repeat(64),
            errors: [],
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const ledgerPages = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: pagesFetch,
    });
    const exported = await ledgerPages.exportAllReceipts(2);
    expect(exported.receipts.map((r) => r.seq)).toEqual([1, 2, 3]);

    const previewFetch: typeof fetch = vi.fn(async (input) => {
      expect(String(input)).toContain("/v1/actions?dryRun=true");
      return new Response(
        JSON.stringify({
          dryRun: true,
          payloadSha256: "a".repeat(64),
          policyVersion: 1,
          evaluation: {
            decision: "require_approval",
            effectiveRisk: "high",
            reason: "caller_required_approval",
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const ledgerOk = createActionLedger({
      url: "http://localhost:4100",
      apiKey: "al_dev_test",
      fetch: previewFetch,
    });
    const prev = await ledgerOk.preview({
      action: "linear.issue.addComment",
      target: "issue:1",
      risk: "high",
      requireApproval: true,
      input: { body: "Hi" },
    });
    expect(prev.dryRun).toBe(true);
    expect(prev.evaluation.decision).toBe("require_approval");
  });
});
