import { createHmac, generateKeyPairSync, sign, type JsonWebKey } from "node:crypto";
import {
  ARCHWAY_API_VERSION,
  ARCHWAY_VERSION_HEADER,
  verifyReceiptChain,
} from "@archwayai/action-ledger-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { createActionLedgerAuth } from "./auth.ts";
import { createPool, runMigrations, withOrgTx } from "./db/client.ts";
import { createActionLedgerService, type SlackNotifier } from "./service.ts";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"];

function assertDisposableTestDatabase(urlStr: string): void {
  if (process.env["ALLOW_DESTRUCTIVE_PG_TEST"] === "1") return;
  const dbName = new URL(urlStr).pathname.replace(/^\//, "");
  if (!/(?:^|[_-])test$/i.test(dbName)) {
    throw new Error(
      `Refusing to run destructive integration tests against database '${dbName}'. ` +
        `Use a disposable database ending in '_test' or '-test' via TEST_DATABASE_URL (or set ALLOW_DESTRUCTIVE_PG_TEST=1).`,
    );
  }
}

function signSlackPayload(secret: string, payloadObj: unknown) {
  const ts = Math.floor(Date.now() / 1000);
  const rawBody = new URLSearchParams({ payload: JSON.stringify(payloadObj) }).toString();
  const sig = `v0=${createHmac("sha256", secret).update(`v0:${ts}:${rawBody}`, "utf8").digest("hex")}`;
  return { ts: String(ts), sig, rawBody };
}

describe.skipIf(!TEST_DATABASE_URL)(
  "Archway Action Ledger real-Postgres governance & security invariants",
  () => {
    const AUTH_SECRET = "pg-test-auth-secret-minimum-32-bytes-long!!";
    const WARRANT_SECRET = "pg-test-warrant-secret-minimum-32-bytes-long!!";
    const SLACK_SECRET = "pg-test-slack-signing-secret-123456";

    const pool = createPool(TEST_DATABASE_URL!);
    const slackUpdates: Array<Record<string, unknown>> = [];
    const mockSlack: SlackNotifier = {
      postApprovalCard: vi.fn(async (p) => ({ channel: p.channelId, ts: "1765000000.000100" })),
      updateDecisionCard: vi.fn(async (p) => {
        slackUpdates.push(p as unknown as Record<string, unknown>);
      }),
    };

    let fakeNow = new Date("2026-12-12T18:00:00.000Z");
    const auth = createActionLedgerAuth({
      pool,
      origin: "http://localhost:4100/",
      secret: AUTH_SECRET,
      trustedOrigins: ["http://localhost:4100/", "http://localhost:4101/"],
    });
    const service = createActionLedgerService({
      pool,
      auth,
      warrantSecret: WARRANT_SECRET,
      cockpitOrigin: "http://localhost:4101",
      slack: mockSlack,
      now: () => fakeNow,
    });
    const app = createApp({
      auth,
      service,
      origin: "http://localhost:4100",
      cockpitOrigin: "http://localhost:4101",
      slackSigningSecret: SLACK_SECRET,
    });
    const COCKPIT_ORIGIN = "http://localhost:4101";

    let orgA!: { orgId: string; userId: string; apiKey: string; agentId: string; cookie: string };
    let orgB!: { orgId: string; userId: string; apiKey: string; agentId: string; cookie: string };

    async function signIn(email: string, password: string): Promise<string> {
      const res = await app.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: COCKPIT_ORIGIN },
        body: JSON.stringify({ email, password }),
      });
      expect(res.status).toBe(200);
      const cookies = res.headers.getSetCookie();
      return cookies.map((c) => c.split(";")[0]).join("; ");
    }

    beforeAll(async () => {
      assertDisposableTestDatabase(TEST_DATABASE_URL!);
      await runMigrations(pool);
      await pool.query(`ALTER TABLE al_receipts DISABLE TRIGGER trg_al_receipts_no_truncate`);
      await pool.query(
        `TRUNCATE al_feedback, al_decisions, al_warrants, al_actions, al_kill_switches, al_policies, al_api_keys, al_members, al_orgs, "session", "account", "verification", "user" CASCADE`,
      );
      await pool.query(`TRUNCATE al_receipts`);
      await pool.query(`ALTER TABLE al_receipts ENABLE TRIGGER trg_al_receipts_no_truncate`);

      const a = await service.bootstrapOrg({
        slug: "acme-brand",
        name: "Acme Brand",
        ownerEmail: "owner@acme.test",
        ownerPassword: "password-12345678",
        ownerName: "Alex Owner",
        slackChannelId: "C_APPROVALS",
        slackTeamId: "T_ACME_01",
        ownerSlackUserId: "U_OWNER_01",
        initialPolicy: [
          { action: "gorgias.note.add", mode: "require_approval" },
          { action: "gorgias.tag.add", mode: "auto" },
          {
            action: "shopify.refund.create",
            mode: "auto",
            maxAmountCents: 5000,
            dailyCapCents: 8000,
          },
        ],
      });
      const b = await service.bootstrapOrg({
        slug: "other-brand",
        name: "Other Brand",
        ownerEmail: "owner@other.test",
        ownerPassword: "password-12345678",
        ownerName: "Other Owner",
      });
      orgA = { ...a, cookie: await signIn("owner@acme.test", "password-12345678") };
      orgB = { ...b, cookie: await signIn("owner@other.test", "password-12345678") };
    }, 30_000);

    afterAll(async () => {
      await pool.end();
    });

    it("enforces full propose -> human approve -> single-use warrant -> receipt chain + anti-self-approve", async () => {
      const proposeRes = await app.request("/v1/actions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "gorgias-ticket-42-note-1",
        },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:42",
          subject: "customer@acme.test",
          summary: "Add internal refund-eligibility note on ticket #42",
          input: { ticketId: 42, body: "Verified order #9910; eligible for replacement." },
        }),
      });
      expect(proposeRes.status).toBe(202);
      const proposed = (await proposeRes.json()) as {
        action: { id: string; status: string; payloadSha256: string; subjectRef: string };
      };
      expect(proposed.action.status).toBe("pending_approval");
      expect(proposed.action.subjectRef).toMatch(/^subj_[0-9a-f]{32}$/);

      const replayRes = await app.request("/v1/actions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "gorgias-ticket-42-note-1",
        },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:42",
          subject: "customer@acme.test",
          summary: "Add internal refund-eligibility note on ticket #42",
          input: { ticketId: 42, body: "Verified order #9910; eligible for replacement." },
        }),
      });
      expect(replayRes.status).toBe(202);
      expect(((await replayRes.json()) as { action: { id: string } }).action.id).toBe(
        proposed.action.id,
      );

      const selfVote = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${proposed.action.id}/decide`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: proposed.action.payloadSha256,
          }),
        },
      );
      expect(selfVote.status).toBe(403);
      expect(((await selfVote.json()) as { code: string }).code).toBe("agent_not_allowed");

      const noOrigin = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${proposed.action.id}/decide`,
        {
          method: "POST",
          headers: { cookie: orgA.cookie, "content-type": "application/json" },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: proposed.action.payloadSha256,
          }),
        },
      );
      expect(noOrigin.status).toBe(403);
      expect(((await noOrigin.json()) as { code: string }).code).toBe("csrf_origin_refused");

      const textPlainCsrf = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${proposed.action.id}/decide`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "text/plain",
          },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: proposed.action.payloadSha256,
          }),
        },
      );
      expect(textPlainCsrf.status).toBe(415);

      const badDigest = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${proposed.action.id}/decide`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ verdict: "approve", payloadSha256: "f".repeat(64) }),
        },
      );
      expect(badDigest.status).toBe(409);

      const approveRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${proposed.action.id}/decide`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: proposed.action.payloadSha256,
          }),
        },
      );
      expect(approveRes.status).toBe(200);
      expect(slackUpdates.length).toBeGreaterThanOrEqual(1);

      const pollRes = await app.request(`/v1/actions/${proposed.action.id}`, {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(pollRes.status).toBe(200);
      const polled = (await pollRes.json()) as { action: { status: string }; warrant: string };
      expect(polled.action.status).toBe("approved");
      expect(polled.warrant).toMatch(/^war_v1\./);

      const preflight = await app.request("/v1/warrants/verify", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: polled.warrant }),
      });
      expect(preflight.status).toBe(200);

      const completeRes = await app.request(`/v1/actions/${proposed.action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          warrant: polled.warrant,
          outcome: "succeeded",
          providerRef: "gorgias_msg_777",
        }),
      });
      expect(completeRes.status).toBe(200);

      const replayComplete = await app.request(`/v1/actions/${proposed.action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: polled.warrant, outcome: "succeeded" }),
      });
      expect(replayComplete.status).toBe(409);
      expect(((await replayComplete.json()) as { code: string }).code).toBe(
        "warrant_already_consumed",
      );

      const receiptsRes = await app.request("/v1/receipts", {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(receiptsRes.status).toBe(200);
      const { receipts, verification } = (await receiptsRes.json()) as {
        receipts: Parameters<typeof verifyReceiptChain>[0];
        verification: ReturnType<typeof verifyReceiptChain>;
      };
      expect(verification.ok).toBe(true);
      expect(verifyReceiptChain(receipts, { expectedOrgId: orgA.orgId }).ok).toBe(true);
      expect(JSON.stringify(receipts)).not.toContain("customer@acme.test");
    });

    it("verifies Slack Model D signed approval and blocks unlinked Slack users", async () => {
      const pRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:99",
          input: { body: "Slack approval test" },
        }),
      });
      const { action } = (await pRes.json()) as { action: { id: string; payloadSha256: string } };

      const unlinked = signSlackPayload(SLACK_SECRET, {
        type: "block_actions",
        user: { id: "U_RANDOM_MEMBER" },
        actions: [
          {
            action_id: "archway_approve",
            value: JSON.stringify({
              orgId: orgA.orgId,
              actionId: action.id,
              payloadSha256: action.payloadSha256,
            }),
          },
        ],
      });
      const denied = await app.request("/v1/webhooks/slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": unlinked.ts,
          "x-slack-signature": unlinked.sig,
        },
        body: unlinked.rawBody,
      });
      expect(denied.status).toBe(403);

      const wrongTeam = signSlackPayload(SLACK_SECRET, {
        type: "block_actions",
        team: { id: "T_ATTACKER_WORKSPACE" },
        user: { id: "U_OWNER_01" },
        actions: [
          {
            action_id: "archway_approve",
            value: JSON.stringify({
              orgId: orgA.orgId,
              actionId: action.id,
              payloadSha256: action.payloadSha256,
            }),
          },
        ],
      });
      const wrongTeamRes = await app.request("/v1/webhooks/slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": wrongTeam.ts,
          "x-slack-signature": wrongTeam.sig,
        },
        body: wrongTeam.rawBody,
      });
      expect(wrongTeamRes.status).toBe(403);

      const linked = signSlackPayload(SLACK_SECRET, {
        type: "block_actions",
        team: { id: "T_ACME_01" },
        channel: { id: "C_APPROVALS" },
        message: { ts: "1765000000.000100" },
        user: { id: "U_OWNER_01" },
        actions: [
          {
            action_id: "archway_approve",
            value: JSON.stringify({
              orgId: orgA.orgId,
              actionId: action.id,
              payloadSha256: action.payloadSha256,
            }),
          },
        ],
      });
      const ok = await app.request("/v1/webhooks/slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": linked.ts,
          "x-slack-signature": linked.sig,
        },
        body: linked.rawBody,
      });
      expect(ok.status).toBe(200);
    });

    it("enforces kill switch, daily spend caps, outcome_unknown reconciliation, two-org isolation, and append-only DB trigger", async () => {
      const [r1, r2] = await Promise.all([
        app.request("/v1/actions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgA.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": "refund-race-1",
          },
          body: JSON.stringify({
            action: "shopify.refund.create",
            target: "order:1001",
            amountCents: 4500,
            currency: "USD",
            input: { orderId: 1001 },
          }),
        }),
        app.request("/v1/actions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgA.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": "refund-race-2",
          },
          body: JSON.stringify({
            action: "shopify.refund.create",
            target: "order:1002",
            amountCents: 4500,
            currency: "USD",
            input: { orderId: 1002 },
          }),
        }),
      ]);
      const statuses = [r1.status, r2.status].toSorted((a, b) => a - b);
      expect(statuses).toEqual([200, 202]);
      const autoRes = r1.status === 200 ? r1 : r2;
      const autoKey = r1.status === 200 ? "refund-race-1" : "refund-race-2";
      const autoOrder = r1.status === 200 ? 1001 : 1002;
      const { action: autoAction, warrant: autoWarrant } = (await autoRes.json()) as {
        action: { id: string };
        warrant: string;
      };

      const swRes = await app.request(`/v1/orgs/${orgA.orgId}/kill-switches`, {
        method: "POST",
        headers: {
          cookie: orgA.cookie,
          origin: COCKPIT_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "org", reason: "Emergency drill" }),
      });
      expect(swRes.status).toBe(201);
      const { id: switchId } = (await swRes.json()) as { id: string };

      const blockedWarrant = await app.request("/v1/warrants/verify", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: autoWarrant }),
      });
      expect(blockedWarrant.status).toBe(409);

      const replayKilled = await app.request("/v1/actions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": autoKey,
        },
        body: JSON.stringify({
          action: "shopify.refund.create",
          target: `order:${autoOrder}`,
          amountCents: 4500,
          currency: "USD",
          input: { orderId: autoOrder },
        }),
      });
      expect(((await replayKilled.json()) as { warrant?: string }).warrant).toBeUndefined();

      const blockedComplete = await app.request(`/v1/actions/${autoAction.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: autoWarrant, outcome: "succeeded" }),
      });
      expect(blockedComplete.status).toBe(409);

      const blockedPropose = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:1",
          input: { tag: "vip" },
        }),
      });
      expect(blockedPropose.status).toBe(403);

      const relRes = await app.request(`/v1/orgs/${orgA.orgId}/kill-switches/${switchId}`, {
        method: "DELETE",
        headers: { cookie: orgA.cookie, origin: COCKPIT_ORIGIN },
      });
      expect(relRes.status).toBe(200);

      const unkRes = await app.request(`/v1/actions/${autoAction.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: autoWarrant, outcome: "unknown", errorCode: "timeout" }),
      });
      expect(unkRes.status).toBe(200);
      expect(((await unkRes.json()) as { action: { status: string } }).action.status).toBe(
        "outcome_unknown",
      );

      const recRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${autoAction.id}/reconcile`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            resolution: "confirmed_succeeded",
            providerRef: "re_123",
            note: "Verified in Stripe",
          }),
        },
      );
      expect(recRes.status).toBe(200);
      const recJson = (await recRes.json()) as {
        action: { status: string };
        receipt: { body: Record<string, unknown> };
        reconciliationNote: string;
      };
      expect(recJson.action.status).toBe("reconciled");
      expect(recJson.reconciliationNote).toBe("Verified in Stripe");
      expect(recJson.receipt.body["note"]).toBeUndefined();
      const persistedNote = await pool.query<{ reconciliation_note: string | null }>(
        `SELECT reconciliation_note FROM al_warrants WHERE action_id = $1`,
        [autoAction.id],
      );
      expect(persistedNote.rows[0]?.reconciliation_note).toBe("Verified in Stripe");

      expect(
        (
          await app.request(`/v1/actions/${autoAction.id}`, {
            headers: { authorization: `Bearer ${orgB.apiKey}` },
          })
        ).status,
      ).toBe(404);
      expect(
        (await app.request(`/v1/orgs/${orgA.orgId}/actions`, { headers: { cookie: orgB.cookie } }))
          .status,
      ).toBe(404);
      expect(
        (await app.request(`/v1/orgs/${orgA.orgId}/receipts`, { headers: { cookie: orgB.cookie } }))
          .status,
      ).toBe(404);

      await pool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'al_rls_tester') THEN
            CREATE ROLE al_rls_tester NOSUPERUSER NOBYPASSRLS;
          END IF;
        END $$;
      `);
      await pool.query(`GRANT USAGE ON SCHEMA public TO al_rls_tester`);
      await pool.query(`GRANT SELECT ON al_actions, al_receipts, al_warrants TO al_rls_tester`);
      const rlsClient = await pool.connect();
      try {
        await rlsClient.query("BEGIN");
        await rlsClient.query("SET LOCAL ROLE al_rls_tester");
        const unsetRows = await rlsClient.query(`SELECT id FROM al_actions`);
        expect(unsetRows.rows).toHaveLength(0);
        await rlsClient.query("SELECT set_config('app.org_id', $1, true)", [orgB.orgId]);
        const leakedActions = await rlsClient.query(`SELECT id FROM al_actions WHERE org_id = $1`, [
          orgA.orgId,
        ]);
        const leakedReceipts = await rlsClient.query(
          `SELECT id FROM al_receipts WHERE org_id = $1`,
          [orgA.orgId],
        );
        expect(leakedActions.rows).toHaveLength(0);
        expect(leakedReceipts.rows).toHaveLength(0);
        await rlsClient.query("COMMIT");
      } finally {
        rlsClient.release();
      }

      await expect(pool.query(`UPDATE al_receipts SET verb = 'tampered'`)).rejects.toThrow(
        /append-only/,
      );
      await expect(pool.query(`DELETE FROM al_receipts`)).rejects.toThrow(/append-only/);
      await expect(pool.query(`TRUNCATE al_receipts`)).rejects.toThrow(/append-only/);

      const chain = await service.verifyOrgReceipts(orgA.orgId);
      expect(chain.ok).toBe(true);
      expect(chain.count).toBeGreaterThanOrEqual(10);
    }, 30_000);

    it("enforces multi-agent warrant/kill-switch isolation, API key scopes, and 400 on invalid canonical payloads", async () => {
      const keyRes = await app.request(`/v1/orgs/${orgA.orgId}/api-keys`, {
        method: "POST",
        headers: {
          cookie: orgA.cookie,
          origin: COCKPIT_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Second Agent", agentId: "agt_secondary", env: "dev" }),
      });
      expect(keyRes.status).toBe(201);
      const agentB = (await keyRes.json()) as { id: string; rawKey: string };

      const pRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:500",
          input: { tag: "priority" },
        }),
      });
      expect(pRes.status).toBe(200);
      const { action, warrant } = (await pRes.json()) as {
        action: { id: string };
        warrant: string;
      };

      const peekB = await app.request(`/v1/actions/${action.id}`, {
        headers: { authorization: `Bearer ${agentB.rawKey}` },
      });
      expect(peekB.status).toBe(200);
      expect(((await peekB.json()) as { warrant?: string }).warrant).toBeUndefined();

      const stealComplete = await app.request(`/v1/actions/${action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${agentB.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant, outcome: "succeeded" }),
      });
      expect(stealComplete.status).toBe(403);
      expect(((await stealComplete.json()) as { code: string }).code).toBe("agent_mismatch");

      const swRes = await app.request(`/v1/orgs/${orgA.orgId}/kill-switches`, {
        method: "POST",
        headers: {
          cookie: orgA.cookie,
          origin: COCKPIT_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "agent", target: orgA.agentId, reason: "Agent A paused" }),
      });
      expect(swRes.status).toBe(201);
      const { id: swId } = (await swRes.json()) as { id: string };

      const proxyCheck = await app.request("/v1/warrants/verify", {
        method: "POST",
        headers: { authorization: `Bearer ${agentB.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant }),
      });
      expect(proxyCheck.status).toBe(409);
      expect(((await proxyCheck.json()) as { code: string }).code).toBe("kill_switch_active");

      expect(
        (
          await app.request(`/v1/orgs/${orgA.orgId}/kill-switches/${swId}`, {
            method: "DELETE",
            headers: { cookie: orgA.cookie, origin: COCKPIT_ORIGIN },
          })
        ).status,
      ).toBe(200);

      await pool.query(
        `UPDATE al_api_keys SET scopes = ARRAY['receipts:read']::TEXT[] WHERE id = $1`,
        [agentB.id],
      );
      const readOnlyPropose = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${agentB.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:501",
          input: { tag: "vip" },
        }),
      });
      expect(readOnlyPropose.status).toBe(403);
      expect(((await readOnlyPropose.json()) as { code: string }).code).toBe("insufficient_scope");
      expect(
        (
          await app.request("/v1/receipts", {
            headers: { authorization: `Bearer ${agentB.rawKey}` },
          })
        ).status,
      ).toBe(200);

      const badCanonical = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: '{"action":"gorgias.tag.add","target":"ticket:502","input":{"bad":"\\ud800"}}',
      });
      expect(badCanonical.status).toBe(400);
      const badJson = (await badCanonical.json()) as { code: string; retryable: boolean };
      expect(badJson.code).toBe("invalid_canonical_payload");
      expect(badJson.retryable).toBe(false);

      const beforeCount = (await service.verifyOrgReceipts(orgA.orgId)).count;
      const previewRes = await app.request("/v1/actions?dryRun=true", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:503",
          requireApproval: true,
          input: { tag: "escalated" },
        }),
      });
      expect(previewRes.status).toBe(200);
      const previewJson = (await previewRes.json()) as {
        dryRun: boolean;
        evaluation: { decision: string; reason: string };
      };
      expect(previewJson.dryRun).toBe(true);
      expect(previewJson.evaluation).toMatchObject({
        decision: "require_approval",
        reason: "caller_required_approval",
      });
      expect((await service.verifyOrgReceipts(orgA.orgId)).count).toBe(beforeCount);

      const camelRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "linear.issue.addComment",
          target: "issue:ENG-123",
          input: { body: "Check comment" },
        }),
      });
      expect(camelRes.status).toBe(202);
      const camelJson = (await camelRes.json()) as {
        action: { id: string; payloadSha256: string };
      };

      const deepLinkRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${camelJson.action.id}`,
        { headers: { cookie: orgA.cookie } },
      );
      expect(deepLinkRes.status).toBe(200);
      const deepLinkJson = (await deepLinkRes.json()) as { action: { id: string } };
      expect(deepLinkJson.action.id).toBe(camelJson.action.id);

      const pageRes = await app.request("/v1/receipts?afterSeq=1&limit=2", {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(pageRes.status).toBe(200);
      const pageJson = (await pageRes.json()) as {
        receipts: Array<{ seq: number }>;
        verification: { ok: boolean; count: number };
      };
      expect(pageJson.receipts.length).toBe(2);
      expect(pageJson.receipts[0]!.seq).toBe(2);
      expect(pageJson.verification.ok).toBe(true);

      const missingChanSlack = signSlackPayload(SLACK_SECRET, {
        type: "block_actions",
        team: { id: "T_ACME_01" },
        user: { id: "U_OWNER_01" },
        message: { ts: "1765000000.000100" },
        actions: [
          {
            action_id: "archway_approve",
            value: JSON.stringify({
              orgId: orgA.orgId,
              actionId: camelJson.action.id,
              payloadSha256: camelJson.action.payloadSha256,
            }),
          },
        ],
      });
      const slackNoChanRes = await app.request("/v1/webhooks/slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": missingChanSlack.ts,
          "x-slack-signature": missingChanSlack.sig,
        },
        body: missingChanSlack.rawBody,
      });
      expect(slackNoChanRes.status).toBe(403);
      expect(((await slackNoChanRes.json()) as { code: string }).code).toBe(
        "slack_channel_mismatch",
      );

      const revokeRes = await app.request(`/v1/orgs/${orgA.orgId}/api-keys/${agentB.id}`, {
        method: "DELETE",
        headers: { cookie: orgA.cookie, origin: COCKPIT_ORIGIN },
      });
      expect(revokeRes.status).toBe(200);
      const afterRevoke = await app.request("/v1/receipts", {
        headers: { authorization: `Bearer ${agentB.rawKey}` },
      });
      expect(afterRevoke.status).toBe(401);

      const listenersBefore = service.events.listenerCount(orgA.orgId);
      const sseRes = await app.request(`/v1/orgs/${orgA.orgId}/events`, {
        headers: { cookie: orgA.cookie, origin: COCKPIT_ORIGIN },
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(sseRes.headers.get("access-control-allow-origin")).toBe(COCKPIT_ORIGIN);
      expect(sseRes.headers.get("access-control-allow-credentials")).toBe("true");
      expect(sseRes.headers.get("vary")).toBe("Origin");
      expect(service.events.listenerCount(orgA.orgId)).toBe(listenersBefore + 1);
      await sseRes.body?.cancel();
      expect(service.events.listenerCount(orgA.orgId)).toBe(listenersBefore);

      const finalChain = await service.verifyOrgReceipts(orgA.orgId);
      expect(finalChain.ok).toBe(true);
    }, 30_000);

    it("runs full HTTP + Better Auth + bootstrapOrg + controls + Slack + warrant + receipt lifecycle under a least-privilege NOSUPERUSER NOBYPASSRLS role", async () => {
      const neonOwnerRole = "al_neon_owner_test";
      const neonOwnerPass = "al-neon-owner-test-pass-1234";
      const appRole = "al_app_runtime";
      const appPass = "al$do$app'runtime-test-pass-2026!";

      await pool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${neonOwnerRole}') THEN
            CREATE ROLE ${neonOwnerRole} LOGIN NOSUPERUSER BYPASSRLS CREATEDB CREATEROLE PASSWORD '${neonOwnerPass}';
          ELSE
            ALTER ROLE ${neonOwnerRole} WITH LOGIN NOSUPERUSER BYPASSRLS CREATEDB CREATEROLE PASSWORD '${neonOwnerPass}';
          END IF;
        END $$;
      `);
      const dbNameRes = await pool.query<{ db: string }>(`SELECT current_database() AS db`);
      await pool.query(`GRANT CONNECT ON DATABASE "${dbNameRes.rows[0]!.db}" TO ${neonOwnerRole}`);
      await pool.query(`DROP OWNED BY ${appRole}`).catch(() => {});
      await pool.query(`DROP ROLE IF EXISTS ${appRole}`);

      const neonOwnerUrl = new URL(TEST_DATABASE_URL!);
      neonOwnerUrl.username = neonOwnerRole;
      neonOwnerUrl.password = neonOwnerPass;
      const neonOwnerPool = createPool(neonOwnerUrl.toString());
      try {
        const execSafeRoleDo = async (targetRole: string, targetPass: string) => {
          const stmtRes = await neonOwnerPool.query<{ sql: string }>(
            `SELECT format(
              'DO %L;',
              format(
                'DECLARE
                   r RECORD;
                   v_role TEXT := %L;
                   v_pass TEXT := %L;
                 BEGIN
                   IF v_pass IS NULL OR length(trim(v_pass)) < 16 THEN
                     RAISE EXCEPTION ''app_password must be >= 16 chars'';
                   END IF;
                   SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole INTO r FROM pg_roles WHERE rolname = v_role;
                   IF NOT FOUND THEN
                     EXECUTE format(''CREATE ROLE %%I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %%L'', v_role, v_pass);
                   ELSE
                     IF r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole THEN
                       RAISE EXCEPTION ''Existing role %% has forbidden elevated privileges'', v_role;
                     END IF;
                     EXECUTE format(''ALTER ROLE %%I WITH LOGIN PASSWORD %%L'', v_role, v_pass);
                   END IF;
                 END;',
                $1::text, $2::text
              )
            ) AS sql`,
            [targetRole, targetPass],
          );
          await neonOwnerPool.query(stmtRes.rows[0]!.sql);
        };

        await execSafeRoleDo(appRole, appPass);
        await execSafeRoleDo(appRole, appPass);

        await expect(execSafeRoleDo(neonOwnerRole, appPass)).rejects.toThrow(
          /forbidden elevated privileges/i,
        );
      } finally {
        await neonOwnerPool.end();
      }

      await pool.query(`GRANT CONNECT ON DATABASE "${dbNameRes.rows[0]!.db}" TO ${appRole}`);
      await pool.query(`GRANT USAGE ON SCHEMA public TO ${appRole}`);
      await pool.query(
        `REVOKE ALL ON TABLE "user", "session", "account", "verification", al_orgs, al_members, al_api_keys, al_policies, al_kill_switches, al_actions, al_decisions, al_feedback, al_warrants, al_receipts FROM PUBLIC`,
      );
      await pool.query(
        `REVOKE ALL ON TABLE "user", "session", "account", "verification", al_orgs, al_members, al_api_keys, al_policies, al_kill_switches, al_actions, al_decisions, al_feedback, al_warrants, al_receipts FROM ${appRole}`,
      );
      await pool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "user", "session", "account", "verification" TO ${appRole}`,
      );
      await pool.query(
        `GRANT SELECT, INSERT ON TABLE al_orgs, al_members, al_decisions, al_feedback, al_receipts TO ${appRole}`,
      );
      await pool.query(
        `GRANT SELECT, INSERT, UPDATE ON TABLE al_api_keys, al_policies, al_kill_switches, al_actions, al_warrants TO ${appRole}`,
      );
      await pool.query(`REVOKE ALL ON FUNCTION al_lookup_api_key(TEXT) FROM PUBLIC`);
      await pool.query(`REVOKE ALL ON FUNCTION al_list_user_orgs(TEXT) FROM PUBLIC`);
      await pool.query(`REVOKE ALL ON FUNCTION al_lookup_member_role(TEXT, TEXT) FROM PUBLIC`);
      await pool.query(`REVOKE ALL ON FUNCTION al_lookup_slack_approver(TEXT, TEXT) FROM PUBLIC`);
      await pool.query(
        `GRANT EXECUTE ON FUNCTION al_lookup_api_key(TEXT), al_list_user_orgs(TEXT), al_lookup_member_role(TEXT, TEXT), al_lookup_slack_approver(TEXT, TEXT) TO ${appRole}`,
      );

      const runtimeUrl = new URL(TEST_DATABASE_URL!);
      runtimeUrl.username = appRole;
      runtimeUrl.password = appPass;
      const runtimePool = createPool(runtimeUrl.toString());

      try {
        const previewOrigin = "https://preview-deploy.example.test";
        const runtimeAuth = createActionLedgerAuth({
          pool: runtimePool,
          origin: "http://localhost:4100/",
          secret: AUTH_SECRET,
          trustedOrigins: ["http://localhost:4100/", "http://localhost:4101/", previewOrigin],
        });
        const runtimeService = createActionLedgerService({
          pool: runtimePool,
          auth: runtimeAuth,
          warrantSecret: WARRANT_SECRET,
          cockpitOrigin: COCKPIT_ORIGIN,
          slack: mockSlack,
          now: () => fakeNow,
        });
        const runtimeApp = createApp({
          auth: runtimeAuth,
          service: runtimeService,
          origin: "http://localhost:4100",
          cockpitOrigin: COCKPIT_ORIGIN,
          trustedOrigins: [previewOrigin],
          disableSse: true,
          slackSigningSecret: SLACK_SECRET,
        });

        const orgC = await runtimeService.bootstrapOrg({
          slug: "gamma-lp",
          name: "Gamma Least Priv",
          ownerEmail: "owner@gamma.test",
          ownerPassword: "password-gamma-123456",
          ownerName: "Gamma Owner",
          slackChannelId: "C_GAMMA",
          slackTeamId: "T_GAMMA",
          ownerSlackUserId: "U_GAMMA_OWNER",
        });
        expect(orgC.apiKey).toMatch(/^al_dev_/);

        const loginRes = await runtimeApp.request("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: previewOrigin },
          body: JSON.stringify({ email: "owner@gamma.test", password: "password-gamma-123456" }),
        });
        expect(loginRes.status).toBe(200);
        const runtimeCookie = loginRes.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; ");

        const meRes = await runtimeApp.request("/v1/me", { headers: { cookie: runtimeCookie } });
        expect(meRes.status).toBe(200);
        const meJson = (await meRes.json()) as { orgs: Array<{ id: string }> };
        expect(meJson.orgs.some((o) => o.id === orgC.orgId)).toBe(true);

        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgC.orgId}/events`, {
              headers: { cookie: runtimeCookie, origin: previewOrigin },
            })
          ).status,
        ).toBe(204);
        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgB.orgId}/events`, {
              headers: { cookie: runtimeCookie },
            })
          ).status,
        ).toBe(404);

        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgC.orgId}/policy`, {
              method: "PUT",
              headers: {
                cookie: runtimeCookie,
                origin: previewOrigin,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                rules: [
                  { action: "gorgias.note.add", mode: "require_approval" },
                  { action: "*", mode: "require_approval" },
                ],
              }),
            })
          ).status,
        ).toBe(200);

        const swRes = await runtimeApp.request(`/v1/orgs/${orgC.orgId}/kill-switches`, {
          method: "POST",
          headers: {
            cookie: runtimeCookie,
            origin: previewOrigin,
            "content-type": "application/json",
          },
          body: JSON.stringify({ scope: "action", target: "test.noop", reason: "lp test" }),
        });
        expect(swRes.status).toBe(201);
        const swJson = (await swRes.json()) as { id: string };
        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgC.orgId}/kill-switches/${swJson.id}`, {
              method: "DELETE",
              headers: { cookie: runtimeCookie, origin: previewOrigin },
            })
          ).status,
        ).toBe(200);

        const keyRes = await runtimeApp.request(`/v1/orgs/${orgC.orgId}/api-keys`, {
          method: "POST",
          headers: {
            cookie: runtimeCookie,
            origin: previewOrigin,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "temp-key", agentId: "agt_temp", env: "dev" }),
        });
        expect(keyRes.status).toBe(201);
        const keyJson = (await keyRes.json()) as { id: string };
        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgC.orgId}/api-keys/${keyJson.id}`, {
              method: "DELETE",
              headers: { cookie: runtimeCookie, origin: previewOrigin },
            })
          ).status,
        ).toBe(200);

        const propRes = await runtimeApp.request("/v1/actions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgC.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": "least-priv-flow-1",
          },
          body: JSON.stringify({
            action: "gorgias.note.add",
            target: "ticket:least-priv-1",
            risk: "standard",
            input: { ticketId: "lp1", body: "Least privilege proof" },
          }),
        });
        expect(propRes.status).toBe(202);
        const propJson = (await propRes.json()) as {
          action: { id: string; payloadSha256: string };
        };

        const slackApprove = signSlackPayload(SLACK_SECRET, {
          type: "block_actions",
          team: { id: "T_GAMMA" },
          channel: { id: "C_GAMMA" },
          message: { ts: "1765000000.000100" },
          user: { id: "U_GAMMA_OWNER" },
          actions: [
            {
              action_id: "archway_approve",
              value: JSON.stringify({
                orgId: orgC.orgId,
                actionId: propJson.action.id,
                payloadSha256: propJson.action.payloadSha256,
              }),
            },
          ],
        });
        const slackRes = await runtimeApp.request("/v1/webhooks/slack", {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-slack-request-timestamp": slackApprove.ts,
            "x-slack-signature": slackApprove.sig,
          },
          body: slackApprove.rawBody,
        });
        expect(slackRes.status).toBe(200);

        const pollRes = await runtimeApp.request(`/v1/actions/${propJson.action.id}`, {
          headers: { authorization: `Bearer ${orgC.apiKey}` },
        });
        expect(pollRes.status).toBe(200);
        const pollJson = (await pollRes.json()) as { warrant: string };
        expect(pollJson.warrant).toMatch(/^war_v1\./);

        const verifyRes = await runtimeApp.request("/v1/warrants/verify", {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgC.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ warrant: pollJson.warrant }),
        });
        expect(verifyRes.status).toBe(200);

        const compRes = await runtimeApp.request(`/v1/actions/${propJson.action.id}/complete`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgC.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            warrant: pollJson.warrant,
            outcome: "succeeded",
            providerRef: "lp_note_1",
          }),
        });
        expect(compRes.status).toBe(200);

        const lpRecRes = await runtimeApp.request("/v1/actions/record", {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgC.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "cli.shell.run",
            target: "repo:gamma",
            input: { cmd: "pnpm test" },
            rationale: "Ran unit tests before push",
          }),
        });
        expect(lpRecRes.status).toBe(201);
        const lpRec = (await lpRecRes.json()) as { action: { id: string } };
        const lpFbRes = await runtimeApp.request(
          `/v1/orgs/${orgC.orgId}/actions/${lpRec.action.id}/feedback`,
          {
            method: "POST",
            headers: {
              cookie: runtimeCookie,
              origin: previewOrigin,
              "content-type": "application/json",
            },
            body: JSON.stringify({ signal: "reinforce" }),
          },
        );
        expect(lpFbRes.status).toBe(201);

        expect(
          (
            await runtimeApp.request(`/v1/orgs/${orgB.orgId}/actions`, {
              headers: { cookie: runtimeCookie },
            })
          ).status,
        ).toBe(404);
        expect((await runtimePool.query(`SELECT id FROM al_actions`)).rows).toHaveLength(0);
        expect((await runtimePool.query(`SELECT id FROM al_feedback`)).rows).toHaveLength(0);
        await expect(runtimePool.query(`DELETE FROM al_actions`)).rejects.toThrow(
          /permission denied/i,
        );
        await expect(
          runtimePool.query(`UPDATE al_decisions SET verdict = 'decline'`),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          runtimePool.query(`UPDATE al_feedback SET signal = 'correct'`),
        ).rejects.toThrow(/permission denied/i);
        await expect(runtimePool.query(`DELETE FROM al_feedback`)).rejects.toThrow(
          /permission denied/i,
        );
        await expect(runtimePool.query(`UPDATE al_receipts SET verb = 'tampered'`)).rejects.toThrow(
          /permission denied/i,
        );
        await expect(runtimePool.query(`DELETE FROM al_receipts`)).rejects.toThrow(
          /permission denied/i,
        );
        await expect(runtimePool.query(`TRUNCATE al_receipts`)).rejects.toThrow(
          /permission denied/i,
        );
      } finally {
        await runtimePool.end();
      }
    }, 30_000);

    it("supports 1-call record hooks, policy-violation flagging, delayed outcomes, human feedback, and trace-joined exports", async () => {
      const recRes = await app.request("/v1/actions/record", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "hook-rec-1",
        },
        body: JSON.stringify({
          action: "claude.git.commit",
          target: "repo:storefront",
          input: { files: 3 },
          summary: "Committed checkout tax fix",
          rationale: "Fixed rounding mismatch on discounted shipping",
          runId: "run_hook_01",
          trace: {
            provider: "eve",
            traceId: "tr_abc123",
            spanId: "sp_01",
            url: "https://traces.example.com/tr_abc123",
          },
          outcome: { status: "succeeded", summary: "Commit pushed to feature branch" },
        }),
      });
      expect(recRes.status).toBe(201);
      const recJson = (await recRes.json()) as {
        action: {
          id: string;
          status: string;
          attestation: string;
          policyReason: string;
          policyViolation: boolean;
          rationale: string;
          trace: { provider?: string; traceId?: string; url?: string };
          outcome: { status: string };
        };
        warrant?: string;
        receipt: { verb: string; body: Record<string, unknown> };
        replayed: boolean;
      };
      expect(recJson.replayed).toBe(false);
      expect(recJson.warrant).toBeUndefined();
      expect(recJson.action.status).toBe("recorded");
      expect(recJson.action.attestation).toBe("agent_reported");
      expect(recJson.action.policyReason).toBe("unmanaged_action_observed");
      expect(recJson.action.policyViolation).toBe(false);
      expect(recJson.action.rationale).toContain("rounding mismatch");
      expect(recJson.action.trace?.provider).toBe("eve");
      expect(recJson.receipt.verb).toBe("action.recorded");
      expect(JSON.stringify(recJson.receipt.body)).not.toContain("rounding mismatch");
      expect(recJson.receipt.body["rationaleSha256"]).toMatch(/^[0-9a-f]{64}$/);

      const replayRes = await app.request("/v1/actions/record", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "hook-rec-1",
        },
        body: JSON.stringify({
          action: "claude.git.commit",
          target: "repo:storefront",
          input: { files: 3 },
          summary: "Committed checkout tax fix",
          rationale: "Fixed rounding mismatch on discounted shipping",
          runId: "run_hook_01",
        }),
      });
      expect(replayRes.status).toBe(200);
      expect(((await replayRes.json()) as { replayed: boolean }).replayed).toBe(true);

      const conflictRes = await app.request("/v1/actions/record", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "hook-rec-1",
        },
        body: JSON.stringify({
          action: "claude.git.commit",
          target: "repo:different",
          input: { files: 99 },
        }),
      });
      expect(conflictRes.status).toBe(409);

      const autoRec = await app.request("/v1/actions/record", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:990",
          input: { tag: "vip" },
          rationale: "VIP threshold met",
        }),
      });
      expect(autoRec.status).toBe(201);
      expect(
        ((await autoRec.json()) as { action: { attestation: string; policyViolation: boolean } })
          .action,
      ).toMatchObject({ attestation: "policy_auto", policyViolation: false });

      const bypassRec = await app.request("/v1/actions/record", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:991",
          input: { body: "Bypassed approval gate" },
        }),
      });
      expect(bypassRec.status).toBe(201);
      expect(
        ((await bypassRec.json()) as { action: { attestation: string; policyViolation: boolean } })
          .action,
      ).toMatchObject({ attestation: "agent_reported", policyViolation: true });

      const violationsRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions?policyViolation=true`,
        { headers: { cookie: orgA.cookie } },
      );
      expect(violationsRes.status).toBe(200);
      expect(
        ((await violationsRes.json()) as { actions: Array<{ action: string }> }).actions.some(
          (a) => a.action === "gorgias.note.add",
        ),
      ).toBe(true);

      const outRes = await app.request(`/v1/actions/${recJson.action.id}/outcome`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          status: "positive",
          summary: "PR merged cleanly and production tax diff resolved",
          metrics: { testsPassed: 42, reverted: false },
        }),
      });
      expect(outRes.status).toBe(200);
      const outJson = (await outRes.json()) as {
        action: { outcome: { status: string; metrics?: Record<string, unknown> } };
        receipt: { verb: string };
      };
      expect(outJson.action.outcome.status).toBe("positive");
      expect(outJson.action.outcome.metrics?.["testsPassed"]).toBe(42);
      expect(outJson.receipt.verb).toBe("action.outcome_updated");

      const agentFbRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${recJson.action.id}/feedback`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${orgA.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ signal: "reinforce" }),
        },
      );
      expect(agentFbRes.status).toBe(403);
      expect(((await agentFbRes.json()) as { code: string }).code).toBe("agent_not_allowed");

      const crossOrgFbRes = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${recJson.action.id}/feedback`,
        {
          method: "POST",
          headers: {
            cookie: orgB.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ signal: "reinforce" }),
        },
      );
      expect(crossOrgFbRes.status).toBe(404);

      const fb1 = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${recJson.action.id}/feedback`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ signal: "reinforce" }),
        },
      );
      expect(fb1.status).toBe(201);

      const fb2 = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${recJson.action.id}/feedback`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            signal: "correct",
            reasonCode: "missing_business_rule",
            note: "Always run checkout rounding regression test before committing.",
          }),
        },
      );
      expect(fb2.status).toBe(201);
      const fb2Json = (await fb2.json()) as {
        receipt: { verb: string; body: Record<string, unknown> };
      };
      expect(fb2Json.receipt.verb).toBe("feedback.recorded");
      expect(fb2Json.receipt.body["noteSha256"]).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(fb2Json.receipt.body)).not.toContain("regression test");

      const mdRes = await app.request("/v1/feedback?action=claude.*&format=markdown&limit=3", {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(mdRes.status).toBe(200);
      const mdText = await mdRes.text();
      expect(mdText).toContain("claude.git.commit");
      expect(mdText).toContain("Always run checkout rounding regression test");

      const jsonlRes = await app.request("/v1/feedback?action=claude.git.commit&format=jsonl", {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(jsonlRes.status).toBe(200);
      const jsonlLines = (await jsonlRes.text())
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { runId: string; trace: { traceId: string }; signal: string });
      expect(jsonlLines.length).toBe(2);
      expect(jsonlLines[0]?.runId).toBe("run_hook_01");
      expect(jsonlLines[0]?.trace?.traceId).toBe("tr_abc123");

      const orgBFb = await app.request("/v1/feedback?format=json", {
        headers: { authorization: `Bearer ${orgB.apiKey}` },
      });
      expect(orgBFb.status).toBe(200);
      expect(((await orgBFb.json()) as { feedback: unknown[] }).feedback).toHaveLength(0);

      const briefRes = await app.request(`/v1/orgs/${orgA.orgId}/brief`, {
        headers: { cookie: orgA.cookie },
      });
      expect(briefRes.status).toBe(200);
      const briefJson = (await briefRes.json()) as {
        policyViolations: number;
        feedbackCounts: Record<string, number>;
        autonomyRollup: Array<{ action: string; totalActions: number }>;
      };
      expect(briefJson.policyViolations).toBeGreaterThanOrEqual(1);
      expect(briefJson.feedbackCounts["reinforce"]).toBeGreaterThanOrEqual(1);
      expect(briefJson.autonomyRollup.some((r) => r.action === "claude.git.commit")).toBe(true);

      const allRecsRes = await app.request(`/v1/orgs/${orgA.orgId}/receipts?limit=500`, {
        headers: { cookie: orgA.cookie },
      });
      const allRecs = (await allRecsRes.json()) as {
        receipts: Parameters<typeof verifyReceiptChain>[0];
        verification: { ok: boolean; count: number; headSeq: number; headHash: string };
      };
      expect(allRecs.verification.ok).toBe(true);
      expect(verifyReceiptChain(allRecs.receipts, { expectedOrgId: orgA.orgId }).ok).toBe(true);

      const verifiedRecsRes = await app.request(`/v1/receipts?limit=2&verify=true`, {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(verifiedRecsRes.status).toBe(200);
      const verifiedRecs = (await verifiedRecsRes.json()) as {
        receipts: Array<{ seq: number }>;
        verification: { ok: boolean; count: number; headSeq: number; headHash: string };
      };
      expect(verifiedRecs.receipts).toHaveLength(2);
      expect(verifiedRecs.verification).toEqual(allRecs.verification);

      const idxRes = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'ix_al_%'`,
      );
      const idxNames = new Set(idxRes.rows.map((r) => r.indexname));
      for (const expectedIdx of [
        "ix_al_actions_pending_expiry",
        "ix_al_warrants_org_open",
        "ix_al_actions_daily_auto_spend",
        "ix_al_actions_org_created",
        "ix_al_decisions_org_created",
        "ix_al_decisions_org_declines",
        "ix_al_receipts_org_action_seq",
      ]) {
        expect(idxNames.has(expectedIdx)).toBe(true);
      }
    });

    it("claims single-use pre-flight lease atomically (approved -> executing) to prevent double side effects", async () => {
      const propRes = await app.request("/v1/actions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${orgA.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": "lease-race-1",
        },
        body: JSON.stringify({
          action: "gorgias.tag.add",
          target: "ticket:lease-1",
          input: { tag: "priority" },
        }),
      });
      expect(propRes.status).toBe(200);
      const { action, warrant } = (await propRes.json()) as {
        action: { id: string; status: string };
        warrant: string;
      };
      expect(action.status).toBe("approved");

      const [v1, v2] = await Promise.all([
        app.request("/v1/warrants/verify", {
          method: "POST",
          headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ warrant }),
        }),
        app.request("/v1/warrants/verify", {
          method: "POST",
          headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ warrant }),
        }),
      ]);
      const statuses = [v1.status, v2.status].toSorted((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const rejectedBody = (await (v1.status === 409 ? v1 : v2).json()) as { code: string };
      expect(rejectedBody.code).toBe("warrant_already_executing");

      const pollWhileExecuting = await app.request(`/v1/actions/${action.id}`, {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(pollWhileExecuting.status).toBe(200);
      const polledJson = (await pollWhileExecuting.json()) as {
        action: { status: string };
        warrant?: string;
      };
      expect(polledJson.action.status).toBe("executing");
      expect(polledJson.warrant).toBeUndefined();

      const compRes = await app.request(`/v1/actions/${action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant, outcome: "succeeded", providerRef: "tag_lease_1" }),
      });
      expect(compRes.status).toBe(200);
      expect(((await compRes.json()) as { action: { status: string } }).action.status).toBe(
        "succeeded",
      );
    });

    it("freezes Slack card immediately if Cockpit decides while postApprovalCard is in flight", async () => {
      let releasePost!: () => void;
      let postedReady!: () => void;
      const postedPromise = new Promise<void>((r) => {
        postedReady = r;
      });
      const gatePromise = new Promise<void>((r) => {
        releasePost = r;
      });
      let raceFrozenCount = 0;
      const racingSlack: SlackNotifier = {
        async postApprovalCard({ channelId }) {
          postedReady();
          await gatePromise;
          return { channel: channelId, ts: "1765000000.009999" };
        },
        async updateDecisionCard(params) {
          if (params.ts === "1765000000.009999") raceFrozenCount++;
        },
      };
      const raceService = createActionLedgerService({
        pool,
        auth,
        warrantSecret: WARRANT_SECRET,
        cockpitOrigin: COCKPIT_ORIGIN,
        slack: racingSlack,
        now: () => fakeNow,
      });
      const raceApp = createApp({
        auth,
        service: raceService,
        origin: "http://localhost:4100",
        cockpitOrigin: COCKPIT_ORIGIN,
        slackSigningSecret: SLACK_SECRET,
      });

      const proposePromise = raceApp.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:slack-race-1",
          input: { body: "Race test" },
        }),
      });
      await postedPromise;

      const listRes = await raceApp.request(
        `/v1/orgs/${orgA.orgId}/actions?status=pending_approval`,
        { headers: { cookie: orgA.cookie } },
      );
      const pending = (
        (await listRes.json()) as {
          actions: Array<{ id: string; target: string; payloadSha256: string }>;
        }
      ).actions.find((a) => a.target === "ticket:slack-race-1");
      expect(pending).toBeDefined();

      const decideRes = await raceApp.request(
        `/v1/orgs/${orgA.orgId}/actions/${pending!.id}/decide`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ verdict: "approve", payloadSha256: pending!.payloadSha256 }),
        },
      );
      expect(decideRes.status).toBe(200);
      expect(raceFrozenCount).toBe(0);

      releasePost();
      const proposeRes = await proposePromise;
      expect(proposeRes.status).toBe(202);
      expect(raceFrozenCount).toBe(1);
    });

    it("enforces auto-demotion in al_policies on rollback and >15% drift without demoting sibling wildcard actions", async () => {
      const polRes = await app.request(`/v1/orgs/${orgA.orgId}/policy`, {
        method: "PUT",
        headers: {
          cookie: orgA.cookie,
          origin: COCKPIT_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          rules: [
            {
              action: "demote.*",
              mode: "auto",
              maxAmountCents: 5000,
              dailyCapCents: 50000,
            },
            { action: "*", mode: "require_approval" },
          ],
        }),
      });
      expect(polRes.status).toBe(200);

      const firstAuto = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "demote.refund",
          target: "order:demote-1",
          amountCents: 1000,
          currency: "USD",
          input: { orderId: "demote-1" },
        }),
      });
      expect(firstAuto.status).toBe(200);
      const firstJson = (await firstAuto.json()) as {
        action: { id: string; status: string };
        warrant: string;
      };
      expect(firstJson.action.status).toBe("approved");

      const comp = await app.request(`/v1/actions/${firstJson.action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: firstJson.warrant, outcome: "succeeded" }),
      });
      expect(comp.status).toBe(200);

      const rollbackRes = await app.request(`/v1/actions/${firstJson.action.id}/outcome`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ status: "reverted", summary: "Chargeback reversed refund" }),
      });
      expect(rollbackRes.status).toBe(200);

      const afterDemote = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "demote.refund",
          target: "order:demote-2",
          amountCents: 1000,
          currency: "USD",
          input: { orderId: "demote-2" },
        }),
      });
      expect(afterDemote.status).toBe(202);
      const afterDemoteJson = (await afterDemote.json()) as {
        action: { status: string };
        warrant?: string;
      };
      expect(afterDemoteJson.action.status).toBe("pending_approval");
      expect(afterDemoteJson.warrant).toBeUndefined();

      const siblingAuto = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "demote.tag",
          target: "order:demote-3",
          amountCents: 500,
          currency: "USD",
          input: { tag: "ok" },
        }),
      });
      expect(siblingAuto.status).toBe(200);
      const siblingJson = (await siblingAuto.json()) as {
        action: { id: string };
        warrant: string;
      };

      for (let i = 0; i < 4; i++) {
        const okFb = await app.request(
          `/v1/orgs/${orgA.orgId}/actions/${siblingJson.action.id}/feedback`,
          {
            method: "POST",
            headers: {
              cookie: orgA.cookie,
              origin: COCKPIT_ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify({ signal: "reinforce" }),
          },
        );
        expect(okFb.status).toBe(201);
      }

      const driftFb = await app.request(
        `/v1/orgs/${orgA.orgId}/actions/${siblingJson.action.id}/feedback`,
        {
          method: "POST",
          headers: {
            cookie: orgA.cookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            signal: "correct",
            reasonCode: "wrong_judgment",
            note: "Drifted past 15% threshold (1/5 = 20%)",
          }),
        },
      );
      expect(driftFb.status).toBe(201);

      const siblingAfterDrift = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "demote.tag",
          target: "order:demote-4",
          amountCents: 500,
          currency: "USD",
          input: { tag: "ok2" },
        }),
      });
      expect(siblingAfterDrift.status).toBe(202);
      expect(
        ((await siblingAfterDrift.json()) as { action: { status: string } }).action.status,
      ).toBe("pending_approval");

      const receiptsAfter = await app.request(
        `/v1/orgs/${orgA.orgId}/receipts?limit=500&verify=true`,
        {
          headers: { cookie: orgA.cookie },
        },
      );
      expect(receiptsAfter.status).toBe(200);
      const receiptsJson = (await receiptsAfter.json()) as {
        receipts: Array<{ verb: string; actorId: string; body: Record<string, unknown> }>;
        verification: { ok: boolean };
      };
      expect(receiptsJson.verification.ok).toBe(true);
      expect(
        receiptsJson.receipts.some(
          (r) =>
            r.verb === "policy.updated" &&
            r.actorId === "action-ledger.autonomy" &&
            r.body["demotedAction"] === "demote.refund" &&
            r.body["reason"] === "rollback_detected",
        ),
      ).toBe(true);
      expect(
        receiptsJson.receipts.some(
          (r) =>
            r.verb === "policy.updated" &&
            r.actorId === "action-ledger.autonomy" &&
            r.body["demotedAction"] === "demote.tag" &&
            r.body["reason"] === "drift_threshold_exceeded",
        ),
      ).toBe(true);
    });

    it("serves read-only tenant-scoped GET /v1/attention with strict auth, scope, and status filtering", async () => {
      // Unauthenticated and human-cookie callers are refused with 401.
      const unauth = await app.request("/v1/attention");
      expect(unauth.status).toBe(401);
      expect(unauth.headers.get("cache-control")).toBe("no-store");
      expect(((await unauth.json()) as { code: string }).code).toBe("invalid_api_key");

      const humanCookieRes = await app.request("/v1/attention", {
        headers: { cookie: orgA.cookie },
      });
      expect(humanCookieRes.status).toBe(401);

      // An API key without actions:read scope is refused with 403.
      const restrictedKey = await service.createApiKey(
        { kind: "human", userId: orgA.userId, email: "owner@acme.test", name: "Alex Owner" },
        orgA.orgId,
        { name: "Receipts Only Key", agentId: "agt_receipts_only", env: "dev" },
      );
      await withOrgTx(pool, orgA.orgId, async (client) => {
        await client.query(
          `UPDATE al_api_keys SET scopes = ARRAY['receipts:read']::TEXT[] WHERE id = $1 AND org_id = $2`,
          [restrictedKey.id, orgA.orgId],
        );
      });
      const noScopeRes = await app.request("/v1/attention", {
        headers: { authorization: `Bearer ${restrictedKey.rawKey}` },
      });
      expect(noScopeRes.status).toBe(403);
      expect(((await noScopeRes.json()) as { code: string }).code).toBe("insufficient_scope");

      // Query parameter orgId / org_id is strictly rejected.
      const withOrgParam = await app.request(`/v1/attention?orgId=${orgB.orgId}`, {
        headers: { authorization: `Bearer ${orgA.apiKey}` },
      });
      expect(withOrgParam.status).toBe(400);
      expect(((await withOrgParam.json()) as { code: string }).code).toBe("validation_error");

      // Create two fresh isolated orgs so counts start cleanly at 0.
      const freshA = await service.bootstrapOrg({
        slug: "attention-alpha",
        name: "Attention Alpha",
        ownerEmail: "attention-a@acme.test",
        ownerPassword: "password-12345678",
        ownerName: "Attention A Owner",
        initialPolicy: [
          { action: "safe.auto", mode: "auto" },
          { action: "blocked.deny", mode: "deny" },
          { action: "*", mode: "require_approval" },
        ],
      });
      const freshB = await service.bootstrapOrg({
        slug: "attention-beta",
        name: "Attention Beta",
        ownerEmail: "attention-b@acme.test",
        ownerPassword: "password-12345678",
        ownerName: "Attention B Owner",
        initialPolicy: [{ action: "*", mode: "require_approval" }],
      });
      const freshACookie = await signIn("attention-a@acme.test", "password-12345678");

      // Empty org returns pendingCount: 0 with cache-control: no-store and version header.
      const emptyRes = await app.request("/v1/attention", {
        headers: { authorization: `Bearer ${freshA.apiKey}` },
      });
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.headers.get("cache-control")).toBe("no-store");
      expect(emptyRes.headers.get(ARCHWAY_VERSION_HEADER)).toBe(ARCHWAY_API_VERSION);
      const emptyBody = (await emptyRes.json()) as {
        orgId: string;
        pendingCount: number;
        generatedAt: string;
      };
      expect(emptyBody).toEqual({
        orgId: freshA.orgId,
        pendingCount: 0,
        generatedAt: fakeNow.toISOString(),
      });

      // Propose a mix of actions in freshA and a pending action in freshB.
      // 1) Auto-approved & completed in freshA (must NOT be counted)
      const autoRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "safe.auto", target: "item:1", input: { ok: true } }),
      });
      expect(autoRes.status).toBe(200);
      const autoBody = (await autoRes.json()) as { action: { id: string }; warrant: string };
      const doneRes = await app.request(`/v1/actions/${autoBody.action.id}/complete`, {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ warrant: autoBody.warrant, outcome: "succeeded" }),
      });
      expect(doneRes.status).toBe(200);

      // 2) Auto-approved (still approved, not completed) in freshA (must NOT be counted)
      const approvedRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "safe.auto", target: "item:2", input: { ok: true } }),
      });
      expect(approvedRes.status).toBe(200);

      // 3) Denied by policy in freshA (must NOT be counted)
      const deniedRes = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "blocked.deny", target: "item:3", input: { ok: false } }),
      });
      expect(deniedRes.status).toBe(403);

      // 4) Two pending_approval actions in freshA (MUST be counted = 2)
      const pend1 = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "review.needed", target: "item:4", input: { n: 1 } }),
      });
      expect(pend1.status).toBe(202);
      const pend1Body = (await pend1.json()) as { action: { id: string; payloadSha256: string } };

      const pend2 = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "review.needed", target: "item:5", input: { n: 2 } }),
      });
      expect(pend2.status).toBe(202);

      // 5) One pending_approval action in freshB (must NOT leak into freshA)
      const pendB = await app.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${freshB.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "review.needed", target: "item:b1", input: { n: 1 } }),
      });
      expect(pendB.status).toBe(202);

      const attA = await app.request("/v1/attention", {
        headers: { authorization: `Bearer ${freshA.apiKey}` },
      });
      expect(attA.status).toBe(200);
      expect(await attA.json()).toEqual({
        orgId: freshA.orgId,
        pendingCount: 2,
        generatedAt: fakeNow.toISOString(),
      });

      const attB = await app.request("/v1/attention", {
        headers: { authorization: `Bearer ${freshB.apiKey}` },
      });
      expect(attB.status).toBe(200);
      expect(await attB.json()).toEqual({
        orgId: freshB.orgId,
        pendingCount: 1,
        generatedAt: fakeNow.toISOString(),
      });

      // Approving one pending action in freshA decrements pendingCount to 1.
      const decideRes = await app.request(
        `/v1/orgs/${freshA.orgId}/actions/${pend1Body.action.id}/decide`,
        {
          method: "POST",
          headers: {
            cookie: freshACookie,
            origin: COCKPIT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: pend1Body.action.payloadSha256,
          }),
        },
      );
      expect(decideRes.status).toBe(200);

      const attAAfterApprove = await app.request("/v1/attention", {
        headers: { authorization: `Bearer ${freshA.apiKey}` },
      });
      expect(attAAfterApprove.status).toBe(200);
      expect(await attAAfterApprove.json()).toEqual({
        orgId: freshA.orgId,
        pendingCount: 1,
        generatedAt: fakeNow.toISOString(),
      });

      // OpenAPI spec advertises /v1/attention.
      const openapiRes = await app.request("/v1/openapi.json");
      expect(openapiRes.status).toBe(200);
      const openapi = (await openapiRes.json()) as { paths: Record<string, unknown> };
      expect(openapi.paths["/v1/attention"]).toBeDefined();
    });

    it("verifies Console OIDC human Bearer JWT end-to-end against Postgres without user FK breakage, enforces org scoping and dual-credential rejection", async () => {
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const jwk: JsonWebKey = {
        ...(publicKey.export({ format: "jwk" }) as JsonWebKey),
        kid: "pg-console-key-1",
        use: "sig",
        alg: "RS256",
      };
      const issuer = "https://console.example.test";
      const audience = "https://ledger.example.test";
      const signConsoleJwt = (claims: Record<string, unknown>) => {
        const header = Buffer.from(
          JSON.stringify({ alg: "RS256", kid: "pg-console-key-1", typ: "at+jwt" }),
        ).toString("base64url");
        const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
        const sig = sign("sha256", Buffer.from(`${header}.${payload}`, "ascii"), privateKey);
        return `${header}.${payload}.${sig.toString("base64url")}`;
      };

      const oidcAuth = createActionLedgerAuth({
        pool,
        origin: "http://localhost:4100",
        secret: AUTH_SECRET,
        trustedOrigins: ["http://localhost:4100", COCKPIT_ORIGIN],
        consoleOidc: {
          issuer,
          audience,
          jwks: { keys: [jwk] },
          orgMap: { console_org_acme: orgA.orgId },
          nowMs: () => fakeNow.getTime(),
        },
      });
      const oidcService = createActionLedgerService({
        pool,
        auth: oidcAuth,
        warrantSecret: WARRANT_SECRET,
        cockpitOrigin: COCKPIT_ORIGIN,
        slack: mockSlack,
        now: () => fakeNow,
      });
      const oidcApp = createApp({
        auth: oidcAuth,
        service: oidcService,
        origin: "http://localhost:4100",
        cockpitOrigin: COCKPIT_ORIGIN,
        slackSigningSecret: SLACK_SECRET,
      });

      const nowSec = Math.floor(fakeNow.getTime() / 1000);
      const validJwt = signConsoleJwt({
        iss: issuer,
        aud: audience,
        sub: "usr_oidc_ops",
        org_id: "console_org_acme",
        org_role: "admin",
        actor_kind: "person",
        email: "ops@acme.test",
        name: "Console Operator",
        iat: nowSec - 10,
        exp: nowSec + 600,
      });

      const propRes = await oidcApp.request("/v1/actions", {
        method: "POST",
        headers: { authorization: `Bearer ${orgA.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "gorgias.note.add",
          target: "ticket:oidc-1",
          input: { ticketId: "oidc-1", body: "Console OIDC approval test" },
        }),
      });
      expect(propRes.status).toBe(202);
      const { action } = (await propRes.json()) as {
        action: { id: string; payloadSha256: string };
      };

      const meRes = await oidcApp.request("/v1/me", {
        headers: { authorization: `Bearer ${validJwt}` },
      });
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as {
        user: { userId: string; authSource: string };
        orgs: Array<{ id: string; role: string }>;
      };
      expect(meJson.user.userId).toBe("console:usr_oidc_ops");
      expect(meJson.user.authSource).toBe("console_oidc");
      expect(meJson.orgs).toEqual([
        { id: orgA.orgId, slug: "acme-brand", name: "Acme Brand", role: "admin" },
      ]);

      // Cross-org access with Org A Console JWT -> 403 org_mismatch.
      const crossOrgRes = await oidcApp.request(`/v1/orgs/${orgB.orgId}/actions`, {
        headers: { authorization: `Bearer ${validJwt}` },
      });
      expect(crossOrgRes.status).toBe(403);
      expect(((await crossOrgRes.json()) as { code: string }).code).toBe("org_mismatch");

      // Dual credentials (real Better Auth cookie + valid Console JWT) -> 401 fail-closed.
      const dualRes = await oidcApp.request(`/v1/orgs/${orgA.orgId}/actions`, {
        headers: {
          cookie: orgA.cookie,
          authorization: `Bearer ${validJwt}`,
        },
      });
      expect(dualRes.status).toBe(401);
      expect(((await dualRes.json()) as { code: string }).code).toBe(
        "dual_credentials_not_allowed",
      );

      // Decide action via Console OIDC Bearer JWT without Origin header.
      const decideRes = await oidcApp.request(
        `/v1/orgs/${orgA.orgId}/actions/${action.id}/decide`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${validJwt}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            verdict: "approve",
            payloadSha256: action.payloadSha256,
          }),
        },
      );
      expect(decideRes.status).toBe(200);

      // Record human feedback via Console OIDC Bearer JWT without Origin header.
      const fbRes = await oidcApp.request(`/v1/orgs/${orgA.orgId}/actions/${action.id}/feedback`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${validJwt}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ signal: "reinforce", note: "Approved via Console OIDC" }),
      });
      expect(fbRes.status).toBe(201);

      // Executive brief includes Console OIDC decision via LEFT JOIN "user".
      const briefRes = await oidcApp.request(`/v1/orgs/${orgA.orgId}/brief`, {
        headers: { authorization: `Bearer ${validJwt}` },
      });
      expect(briefRes.status).toBe(200);
      const briefJson = (await briefRes.json()) as {
        notableDecisions: Array<{ actionId: string; actorLabel: string }>;
      };
      expect(
        briefJson.notableDecisions.some(
          (d) => d.actionId === action.id && d.actorLabel === "console:usr_oidc_ops",
        ),
      ).toBe(true);

      // Engage and release kill switch via Console OIDC Bearer JWT.
      const swRes = await oidcApp.request(`/v1/orgs/${orgA.orgId}/kill-switches`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${validJwt}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "action", target: "oidc.drill", reason: "OIDC drill" }),
      });
      expect(swRes.status).toBe(201);
      const { id: swId } = (await swRes.json()) as { id: string };
      expect(
        (
          await oidcApp.request(`/v1/orgs/${orgA.orgId}/kill-switches/${swId}`, {
            method: "DELETE",
            headers: { authorization: `Bearer ${validJwt}` },
          })
        ).status,
      ).toBe(200);

      const chain = await oidcService.verifyOrgReceipts(orgA.orgId);
      expect(chain.ok).toBe(true);
    });
  },
);
