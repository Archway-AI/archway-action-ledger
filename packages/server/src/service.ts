import { EventEmitter } from "node:events";
import {
  DIGEST_DOMAINS,
  GENESIS_PREV_HASH,
  PolicyRulesArraySchema,
  buildReceipt,
  canonicalDigest,
  deriveSubjectPepper,
  evaluatePolicy,
  findBlockingSwitch,
  hashSubjectRef,
  newId,
  signWarrant,
  verifyReceiptChain,
  verifyWarrantToken,
  type ActionOutcome,
  type ActionStatus,
  type ActiveKillSwitch,
  type AttestationMode,
  type ChainVerificationError,
  type ChainVerificationResult,
  type CompleteActionInput,
  type DecideActionInput,
  type KillSwitchInput,
  type PolicyDocument,
  type ProposeActionInput,
  type ReceiptActorType,
  type ReceiptRecord,
  type ReceiptVerb,
  type ReconcileActionInput,
  type RefusalEnvelope,
  type RiskTier,
  type TraceRef,
} from "@archwayai/action-ledger-core";
import type pg from "pg";
import {
  generateApiKeyToken,
  type AgentPrincipal,
  type ActionLedgerAuth,
  type HumanPrincipal,
} from "./auth.ts";
import { checkConsoleOidcOrgScope } from "./console-oidc.ts";
import { withOrgTx } from "./db/client.ts";
import { createHooksService } from "./hooks-service.ts";

export class ServiceError extends Error {
  readonly status: number;
  readonly envelope: RefusalEnvelope;
  constructor(status: number, envelope: RefusalEnvelope) {
    super(`${envelope.code}: ${envelope.message}`);
    this.name = "ServiceError";
    this.status = status;
    this.envelope = envelope;
  }
}

export interface ActionView {
  readonly id: string;
  readonly orgId: string;
  readonly action: string;
  readonly target: string;
  readonly input: Record<string, unknown>;
  readonly payloadSha256: string;
  readonly subjectRef: string | null;
  readonly risk: RiskTier;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly summary: string | null;
  readonly rationale: string | null;
  readonly attestation: AttestationMode;
  readonly trace: TraceRef | null;
  readonly outcome: (ActionOutcome & { readonly updatedAt?: string }) | null;
  readonly policyViolation: boolean;
  readonly agentId: string;
  readonly agentName: string | null;
  readonly runId: string | null;
  readonly status: ActionStatus;
  readonly policyReason: string;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly approvalUrl: string;
  readonly decision?: {
    readonly verdict: "approve" | "decline";
    readonly approverUserId: string;
    readonly channel: "cockpit" | "slack";
    readonly declineReason: string | null;
    readonly note: string | null;
    readonly createdAt: string;
  };
  readonly warrant?: {
    readonly id: string;
    readonly expiresAt: string;
    readonly consumedAt: string | null;
    readonly outcome: string | null;
    readonly providerRef: string | null;
  };
}

export interface AttentionSummary {
  readonly orgId: string;
  readonly pendingCount: number;
  readonly generatedAt: string;
}

export interface SlackNotifier {
  postApprovalCard(params: {
    orgId: string;
    channelId: string;
    action: ActionView;
  }): Promise<{ channel: string; ts: string } | null>;
  updateDecisionCard(params: {
    channel: string;
    ts: string;
    action: ActionView;
    verdict: "approve" | "decline";
    approverLabel: string;
    declineReason?: string | null;
  }): Promise<void>;
}

export interface ActionLedgerServiceConfig {
  readonly pool: pg.Pool;
  readonly auth: ActionLedgerAuth;
  readonly warrantSecret: string;
  readonly subjectPepper?: string;
  readonly cockpitOrigin: string;
  readonly slack?: SlackNotifier;
  readonly now?: () => Date;
}

const DEFAULT_POLICY: PolicyDocument = {
  version: 1,
  rules: [
    {
      action: "*",
      mode: "require_approval",
      description: "Fail-closed default: require human approval for unmatched actions.",
    },
  ],
};

export interface ActiveKillSwitchRow {
  id: string;
  scope: "org" | "agent" | "action";
  target: string | null;
  reason: string;
}

export interface ActionRow {
  id: string;
  org_id: string;
  idempotency_key: string | null;
  idempotency_digest: string | null;
  action: string;
  target: string;
  input_json: Record<string, unknown>;
  payload_sha256: string;
  subject_ref: string | null;
  risk: RiskTier;
  amount_cents: string | null;
  currency: string | null;
  summary: string | null;
  rationale: string | null;
  attestation: AttestationMode;
  trace_json: TraceRef | null;
  outcome_json: (ActionOutcome & { updatedAt?: string }) | null;
  policy_violation: boolean;
  agent_id: string;
  agent_name: string | null;
  run_id: string | null;
  status: ActionStatus;
  policy_reason: string;
  slack_channel: string | null;
  slack_ts: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

export interface ReceiptRow {
  id: string;
  org_id: string;
  seq: string;
  verb: ReceiptVerb;
  action_id: string | null;
  actor_type: ReceiptActorType;
  actor_id: string;
  payload_sha256: string | null;
  subject_ref: string | null;
  body_digest: string;
  body_json: Record<string, unknown>;
  created_at: Date;
  prev_hash: string;
  hash: string;
}

function rowToReceipt(r: ReceiptRow): ReceiptRecord {
  return {
    id: r.id,
    orgId: r.org_id,
    seq: Number(r.seq),
    verb: r.verb,
    actionId: r.action_id,
    actorType: r.actor_type,
    actorId: r.actor_id,
    payloadSha256: r.payload_sha256,
    subjectRef: r.subject_ref,
    bodyDigest: r.body_digest,
    body: r.body_json,
    createdAt: r.created_at.toISOString(),
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

async function loadActiveSwitchesTx(
  client: pg.PoolClient,
  orgId: string,
): Promise<ActiveKillSwitch[]> {
  const res = await client.query<{
    id: string;
    scope: "org" | "agent" | "action";
    target: string | null;
    reason: string;
  }>(
    `SELECT id, scope, target, reason FROM al_kill_switches
     WHERE org_id = $1 AND released_at IS NULL`,
    [orgId],
  );
  return res.rows;
}

async function loadActivePolicyTx(client: pg.PoolClient, orgId: string): Promise<PolicyDocument> {
  const res = await client.query<{ version: number; rules_json: unknown }>(
    `SELECT version, rules_json FROM al_policies
     WHERE org_id = $1 AND active = TRUE LIMIT 1`,
    [orgId],
  );
  const row = res.rows[0];
  if (!row) return DEFAULT_POLICY;
  const parsed = PolicyRulesArraySchema.safeParse(row.rules_json);
  if (!parsed.success) return DEFAULT_POLICY;
  return { version: row.version, rules: parsed.data };
}

export interface EvalContext {
  readonly policy: PolicyDocument;
  readonly activeSwitches: ActiveKillSwitch[];
  readonly dailyAutoSpendCents: number;
  readonly slackChannelId: string | null;
}

async function loadEvalContextTx(
  client: pg.PoolClient,
  orgId: string,
  opts: {
    readonly includeDailySpend: boolean;
    readonly includeSlackChannel?: boolean;
    readonly nowTs: Date;
  },
): Promise<EvalContext> {
  const res = await client.query<{
    policy_version: number | null;
    policy_rules: unknown;
    switches: ActiveKillSwitch[] | null;
    daily_spend: string;
    slack_channel_id: string | null;
  }>(
    `SELECT
       p.version AS policy_version,
       p.rules_json AS policy_rules,
       (SELECT COALESCE(json_agg(json_build_object('id', id, 'scope', scope, 'target', target, 'reason', reason)), '[]'::json)
        FROM al_kill_switches
        WHERE org_id = $1 AND released_at IS NULL) AS switches,
       CASE WHEN $2::boolean THEN
         (SELECT COALESCE(SUM(amount_cents), 0)
          FROM al_actions
          WHERE org_id = $1
            AND policy_reason = 'policy_auto_allowed'
            AND amount_cents IS NOT NULL
            AND created_at >= date_trunc('day', $3::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       ELSE 0 END AS daily_spend,
       CASE WHEN $4::boolean THEN
         (SELECT slack_channel_id FROM al_orgs WHERE id = $1 LIMIT 1)
       ELSE NULL END AS slack_channel_id
     FROM (SELECT 1) AS _ctx
     LEFT JOIN (
       SELECT version, rules_json FROM al_policies WHERE org_id = $1 AND active = TRUE LIMIT 1
     ) AS p ON TRUE`,
    [orgId, opts.includeDailySpend, opts.nowTs, Boolean(opts.includeSlackChannel)],
  );
  const row = res.rows[0];
  let policy: PolicyDocument = DEFAULT_POLICY;
  if (row && row.policy_version !== null) {
    const parsed = PolicyRulesArraySchema.safeParse(row.policy_rules);
    if (parsed.success) {
      policy = { version: row.policy_version, rules: parsed.data };
    }
  }
  return {
    policy,
    activeSwitches: Array.isArray(row?.switches) ? row.switches : [],
    dailyAutoSpendCents: Number(row?.daily_spend ?? 0),
    slackChannelId: row?.slack_channel_id ?? null,
  };
}

export interface OrgEventBus {
  on(orgId: string, listener: (evt: Record<string, unknown>) => void): void;
  off(orgId: string, listener: (evt: Record<string, unknown>) => void): void;
  listenerCount(orgId: string): number;
}

export function createActionLedgerService(cfg: ActionLedgerServiceConfig) {
  const now = cfg.now ?? (() => new Date());
  const subjectPepper = cfg.subjectPepper ?? deriveSubjectPepper(cfg.warrantSecret);
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);
  const events: OrgEventBus = {
    on(orgId, listener) {
      emitter.on(orgId, listener);
    },
    off(orgId, listener) {
      emitter.off(orgId, listener);
    },
    listenerCount(orgId) {
      return emitter.listenerCount(orgId);
    },
  };

  const approvalUrlFor = (orgId: string, actionId: string) =>
    `${cfg.cockpitOrigin.replace(/\/$/, "")}/requests?org=${encodeURIComponent(orgId)}&action=${encodeURIComponent(actionId)}`;

  function rowToAction(r: ActionRow): ActionView {
    return {
      id: r.id,
      orgId: r.org_id,
      action: r.action,
      target: r.target,
      input: r.input_json,
      payloadSha256: r.payload_sha256,
      subjectRef: r.subject_ref,
      risk: r.risk,
      amountCents: r.amount_cents === null ? null : Number(r.amount_cents),
      currency: r.currency,
      summary: r.summary,
      rationale: r.rationale ?? null,
      attestation: r.attestation ?? "warrant_governed",
      trace: r.trace_json ?? null,
      outcome: r.outcome_json ?? null,
      policyViolation: Boolean(r.policy_violation),
      agentId: r.agent_id,
      agentName: r.agent_name,
      runId: r.run_id,
      status: r.status,
      policyReason: r.policy_reason,
      expiresAt: r.expires_at.toISOString(),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      approvalUrl: approvalUrlFor(r.org_id, r.id),
    };
  }

  interface ReceiptDraft {
    readonly verb: ReceiptVerb;
    readonly actionId: string | null;
    readonly actorType: ReceiptActorType;
    readonly actorId: string;
    readonly payloadSha256: string | null;
    readonly subjectRef: string | null;
    readonly body: Record<string, unknown>;
  }

  async function acquireOrgLedgerAndSpendLockTx(
    client: pg.PoolClient,
    orgId: string,
  ): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`al_receipts:${orgId}`]);
  }

  async function acquireIdempotencyLockTx(
    client: pg.PoolClient,
    orgId: string,
    idempotencyKey: string,
  ): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `al_idem:${orgId}:${idempotencyKey}`,
    ]);
  }

  async function acquirePolicyLockTx(client: pg.PoolClient, orgId: string): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`al_policy:${orgId}`]);
  }

  async function appendReceiptsBatchTx(
    client: pg.PoolClient,
    orgId: string,
    drafts: readonly ReceiptDraft[],
    opts: { readonly orgLedgerLockHeld?: boolean } = {},
  ): Promise<ReceiptRecord[]> {
    if (drafts.length === 0) return [];
    if (!opts.orgLedgerLockHeld) {
      await acquireOrgLedgerAndSpendLockTx(client, orgId);
    }
    const head = await client.query<{ seq: string; hash: string }>(
      `SELECT seq, hash FROM al_receipts WHERE org_id = $1 ORDER BY seq DESC LIMIT 1`,
      [orgId],
    );
    let prevSeq = head.rows[0] ? Number(head.rows[0].seq) : 0;
    let prevHash = head.rows[0]?.hash ?? GENESIS_PREV_HASH;
    const records: ReceiptRecord[] = [];
    const placeholders: string[] = [];
    const values: unknown[] = [];

    for (const draft of drafts) {
      const record = buildReceipt({
        id: newId("receipt"),
        orgId,
        seq: prevSeq + 1,
        verb: draft.verb,
        actionId: draft.actionId,
        actorType: draft.actorType,
        actorId: draft.actorId,
        payloadSha256: draft.payloadSha256,
        subjectRef: draft.subjectRef,
        body: draft.body,
        createdAt: now().toISOString(),
        prevHash,
      });
      prevSeq = record.seq;
      prevHash = record.hash;
      records.push(record);
      const base = values.length;
      placeholders.push(
        `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13},$${base + 14})`,
      );
      values.push(
        record.id,
        record.orgId,
        record.seq,
        record.verb,
        record.actionId,
        record.actorType,
        record.actorId,
        record.payloadSha256,
        record.subjectRef,
        record.bodyDigest,
        JSON.stringify(record.body),
        record.createdAt,
        record.prevHash,
        record.hash,
      );
    }

    await client.query(
      `INSERT INTO al_receipts
       (id, org_id, seq, verb, action_id, actor_type, actor_id, payload_sha256, subject_ref, body_digest, body_json, created_at, prev_hash, hash)
       VALUES ${placeholders.join(", ")}`,
      values,
    );
    return records;
  }

  async function appendReceiptTx(
    client: pg.PoolClient,
    params: {
      orgId: string;
      verb: ReceiptVerb;
      actionId: string | null;
      actorType: ReceiptActorType;
      actorId: string;
      payloadSha256: string | null;
      subjectRef: string | null;
      body: Record<string, unknown>;
      orgLedgerLockHeld?: boolean;
    },
  ): Promise<ReceiptRecord> {
    const records = await appendReceiptsBatchTx(
      client,
      params.orgId,
      [
        {
          verb: params.verb,
          actionId: params.actionId,
          actorType: params.actorType,
          actorId: params.actorId,
          payloadSha256: params.payloadSha256,
          subjectRef: params.subjectRef,
          body: params.body,
        },
      ],
      params.orgLedgerLockHeld ? { orgLedgerLockHeld: true } : {},
    );
    return records[0]!;
  }

  async function requireMember(
    orgId: string,
    human: HumanPrincipal,
    allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[],
  ): Promise<"owner" | "admin" | "approver" | "viewer"> {
    if (human.authSource === "console_oidc") {
      let orgRow: { id: string; slug: string } | null = null;
      if (human.consoleOrgId && (human.mappedOrgId === undefined || human.mappedOrgId === orgId)) {
        const orgRes = await cfg.pool.query<{ id: string; slug: string }>(
          `SELECT id, slug FROM al_orgs WHERE id = $1 LIMIT 1`,
          [orgId],
        );
        orgRow = orgRes.rows[0] ?? null;
      }
      const check = checkConsoleOidcOrgScope({
        orgId,
        consoleOrgId: human.consoleOrgId,
        mappedOrgId: human.mappedOrgId,
        orgRole: human.orgRole,
        orgRow,
        allowedRoles,
      });
      if (!check.ok) {
        throw new ServiceError(check.status, {
          code: check.code,
          message: check.message,
          retryable: false,
          next_action: check.nextAction,
        });
      }
      return check.role;
    }

    const res = await cfg.pool.query<{ role: "owner" | "admin" | "approver" | "viewer" }>(
      `SELECT role FROM al_lookup_member_role($1, $2)`,
      [orgId, human.userId],
    );
    const role = res.rows[0]?.role;
    if (!role) {
      throw new ServiceError(404, {
        code: "not_found",
        message: "Organization or resource not found.",
        retryable: false,
        next_action: "Verify the organization ID and membership.",
      });
    }
    if (!allowedRoles.includes(role)) {
      throw new ServiceError(403, {
        code: "insufficient_role",
        message: `Role '${role}' is not permitted to perform this operation.`,
        retryable: false,
        next_action: "Request an approver or org owner to complete this action.",
      });
    }
    return role;
  }

  function signWarrantRow(row: {
    id: string;
    action_id: string;
    org_id: string;
    agent_id: string;
    action: string;
    payload_sha256: string;
    created_at: Date;
    expires_at: Date;
  }): string {
    return signWarrant(
      {
        warrantId: row.id,
        actionId: row.action_id,
        orgId: row.org_id,
        agentId: row.agent_id,
        action: row.action,
        payloadSha256: row.payload_sha256,
        issuedAt: row.created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
      },
      cfg.warrantSecret,
    );
  }

  function emitOrgEvent(orgId: string, type: string, payload: Record<string, unknown>): void {
    emitter.emit(orgId, { type, at: now().toISOString(), ...payload });
  }

  async function sweepOrgTx(client: pg.PoolClient, orgId: string): Promise<void> {
    const ts = now();
    const expiredPending = await client.query<ActionRow>(
      `UPDATE al_actions
       SET status = 'expired', updated_at = $2
       WHERE org_id = $1 AND status = 'pending_approval' AND expires_at <= $2
       RETURNING *`,
      [orgId, ts],
    );

    const unknownWarrants = await client.query<ActionRow>(
      `UPDATE al_actions a
       SET status = 'outcome_unknown', updated_at = $2
       FROM al_warrants w
       WHERE a.org_id = $1
         AND w.org_id = a.org_id
         AND w.action_id = a.id
         AND a.status IN ('approved', 'executing')
         AND w.consumed_at IS NULL
         AND w.expires_at <= $2
       RETURNING a.*`,
      [orgId, ts],
    );

    if (expiredPending.rows.length === 0 && unknownWarrants.rows.length === 0) return;

    const drafts: ReceiptDraft[] = [];
    for (const a of expiredPending.rows) {
      drafts.push({
        verb: "action.expired",
        actionId: a.id,
        actorType: "system",
        actorId: "action-ledger.sweep",
        payloadSha256: a.payload_sha256,
        subjectRef: a.subject_ref,
        body: { action: a.action, expiredAt: ts.toISOString() },
      });
    }
    for (const a of unknownWarrants.rows) {
      drafts.push({
        verb: "action.outcome_unknown",
        actionId: a.id,
        actorType: "system",
        actorId: "action-ledger.sweep",
        payloadSha256: a.payload_sha256,
        subjectRef: a.subject_ref,
        body: { action: a.action, reason: "warrant_expired_uncompleted" },
      });
    }
    await appendReceiptsBatchTx(client, orgId, drafts);
  }

  async function bootstrapOrg(input: {
    slug: string;
    name: string;
    ownerEmail: string;
    ownerPassword: string;
    ownerName: string;
    initialPolicy?: PolicyDocument["rules"];
    slackChannelId?: string;
    slackTeamId?: string;
    ownerSlackUserId?: string;
    apiKeyEnv?: "live" | "dev";
  }): Promise<{
    orgId: string;
    userId: string;
    apiKey: string;
    agentId: string;
  }> {
    const existing = await cfg.pool.query<{ id: string }>(
      `SELECT id FROM "user" WHERE email = $1 LIMIT 1`,
      [input.ownerEmail.toLowerCase()],
    );
    let userId = existing.rows[0]?.id;
    if (!userId) {
      const created = await cfg.auth.signUpEmail({
        email: input.ownerEmail.toLowerCase(),
        password: input.ownerPassword,
        name: input.ownerName,
      });
      userId = created.user.id;
      await cfg.pool.query(`UPDATE "user" SET "emailVerified" = TRUE WHERE id = $1`, [userId]);
    }

    const orgId = newId("org");
    const policyId = newId("policy");
    const keyId = newId("apiKey");
    const agentId = `agt_${input.slug}_default`;
    const key = generateApiKeyToken(input.apiKeyEnv ?? "dev");
    const rules = input.initialPolicy ?? DEFAULT_POLICY.rules;

    await withOrgTx(cfg.pool, orgId, async (client) => {
      await client.query(
        `INSERT INTO al_orgs (id, slug, name, slack_channel_id, slack_team_id) VALUES ($1, $2, $3, $4, $5)`,
        [orgId, input.slug, input.name, input.slackChannelId ?? null, input.slackTeamId ?? null],
      );
      await client.query(
        `INSERT INTO al_members (org_id, user_id, role, slack_user_id) VALUES ($1, $2, 'owner', $3)`,
        [orgId, userId, input.ownerSlackUserId ?? null],
      );
      await client.query(
        `INSERT INTO al_policies (id, org_id, version, rules_json, active, updated_by)
         VALUES ($1, $2, 1, $3, TRUE, $4)`,
        [policyId, orgId, JSON.stringify(rules), userId],
      );
      await client.query(
        `INSERT INTO al_api_keys (id, org_id, name, agent_id, key_prefix, key_hash, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [keyId, orgId, "Default Agent Key", agentId, key.prefix, key.hash, userId],
      );
      await appendReceiptTx(client, {
        orgId,
        verb: "policy.updated",
        actionId: null,
        actorType: "human",
        actorId: userId,
        payloadSha256: null,
        subjectRef: null,
        body: { policyVersion: 1, ruleCount: rules.length },
      });
    });

    return { orgId, userId, apiKey: key.rawKey, agentId };
  }

  async function proposeAction(
    agent: AgentPrincipal,
    input: ProposeActionInput,
    opts: { idempotencyKey?: string } = {},
  ): Promise<{
    action: ActionView;
    warrant?: string;
    receipt: ReceiptRecord;
    replayed: boolean;
  }> {
    const payloadObj = {
      action: input.action,
      target: input.target,
      input: input.input,
      amountCents: input.amountCents ?? null,
      currency: input.currency ?? null,
    };
    const payloadSha256 = canonicalDigest(DIGEST_DOMAINS.actionPayload, payloadObj);
    const subjectRef = input.subject
      ? hashSubjectRef(agent.orgId, input.subject, subjectPepper)
      : null;
    const idemDigest = opts.idempotencyKey
      ? canonicalDigest(DIGEST_DOMAINS.idempotency, {
          action: input.action,
          target: input.target,
          payloadSha256,
          subjectRef,
          risk: input.risk,
          requireApproval: input.requireApproval ?? false,
          agentId: agent.agentId,
        })
      : null;

    const result = await withOrgTx(cfg.pool, agent.orgId, async (client) => {
      await sweepOrgTx(client, agent.orgId);

      if (opts.idempotencyKey) {
        await acquireIdempotencyLockTx(client, agent.orgId, opts.idempotencyKey);
        const existing = await client.query<ActionRow>(
          `SELECT * FROM al_actions WHERE org_id = $1 AND idempotency_key = $2 FOR UPDATE`,
          [agent.orgId, opts.idempotencyKey],
        );
        const row = existing.rows[0];
        if (row) {
          if (row.idempotency_digest !== idemDigest) {
            throw new ServiceError(409, {
              code: "idempotency_conflict",
              message: "Idempotency-Key was already used with a different action payload.",
              retryable: false,
              next_action: "Generate a fresh Idempotency-Key for the new payload.",
            });
          }
          const rec = await client.query<ReceiptRow>(
            `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq DESC LIMIT 1`,
            [agent.orgId, row.id],
          );
          let warrant: string | undefined;
          if (row.status === "approved" && row.agent_id === agent.agentId) {
            const switches = await loadActiveSwitchesTx(client, agent.orgId);
            const blocked =
              findBlockingSwitch(switches, row.agent_id, row.action) ??
              findBlockingSwitch(switches, agent.agentId, row.action);
            if (!blocked) {
              const w = await client.query<{
                id: string;
                action_id: string;
                org_id: string;
                payload_sha256: string;
                created_at: Date;
                expires_at: Date;
                consumed_at: Date | null;
              }>(
                `SELECT id, action_id, org_id, payload_sha256, created_at, expires_at, consumed_at
                 FROM al_warrants WHERE org_id = $1 AND action_id = $2 LIMIT 1`,
                [agent.orgId, row.id],
              );
              if (w.rows[0] && w.rows[0].consumed_at === null && w.rows[0].expires_at > now()) {
                warrant = signWarrantRow({
                  ...w.rows[0],
                  agent_id: row.agent_id,
                  action: row.action,
                });
              }
            }
          }
          return {
            action: rowToAction(row),
            ...(warrant ? { warrant } : {}),
            receipt: rowToReceipt(rec.rows[0]!),
            replayed: true,
            slackChannelId: null as string | null,
          };
        }
      }

      const hasPositiveAmount = input.amountCents !== undefined && input.amountCents > 0;
      if (hasPositiveAmount) {
        await acquireOrgLedgerAndSpendLockTx(client, agent.orgId);
      }

      const evalTs = now();
      const { policy, activeSwitches, dailyAutoSpendCents, slackChannelId } =
        await loadEvalContextTx(client, agent.orgId, {
          includeDailySpend: hasPositiveAmount,
          includeSlackChannel: true,
          nowTs: evalTs,
        });

      const evaluation = evaluatePolicy({
        action: input.action,
        risk: input.risk,
        agentId: agent.agentId,
        ...(input.requireApproval ? { requireApproval: true } : {}),
        ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
        dailyAutoSpendCents,
        policy,
        activeSwitches,
      });

      const actionId = newId("action");
      const createdAt = now();
      const ttlSeconds = input.expiresInSeconds ?? 900;
      const expiresAt = new Date(createdAt.getTime() + ttlSeconds * 1000);
      const status: ActionStatus =
        evaluation.decision === "auto"
          ? "approved"
          : evaluation.decision === "deny"
            ? "denied"
            : "pending_approval";

      const attestation: AttestationMode =
        evaluation.decision === "auto" ? "policy_auto" : "warrant_governed";

      const inserted = await client.query<ActionRow>(
        `INSERT INTO al_actions
         (id, org_id, idempotency_key, idempotency_digest, action, target, input_json, payload_sha256,
          subject_ref, risk, amount_cents, currency, summary, rationale, attestation, trace_json,
          agent_id, agent_name, run_id, status, policy_reason, expires_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23)
         RETURNING *`,
        [
          actionId,
          agent.orgId,
          opts.idempotencyKey ?? null,
          idemDigest,
          input.action,
          input.target,
          JSON.stringify(input.input),
          payloadSha256,
          subjectRef,
          evaluation.effectiveRisk,
          input.amountCents ?? null,
          input.currency ?? null,
          input.summary ?? null,
          input.rationale ?? null,
          attestation,
          input.trace ? JSON.stringify(input.trace) : null,
          agent.agentId,
          input.agentName ?? agent.name,
          input.runId ?? null,
          status,
          evaluation.reason,
          expiresAt,
          createdAt,
        ],
      );
      const actionRow = inserted.rows[0]!;

      const proposedTraceRef =
        input.trace && (input.trace.provider || input.trace.traceId || input.trace.spanId)
          ? {
              ...(input.trace.provider ? { provider: input.trace.provider } : {}),
              ...(input.trace.traceId ? { traceId: input.trace.traceId } : {}),
              ...(input.trace.spanId ? { spanId: input.trace.spanId } : {}),
            }
          : undefined;
      const rationaleSha256 = input.rationale
        ? canonicalDigest(DIGEST_DOMAINS.rationale, input.rationale)
        : undefined;

      const receiptDrafts: ReceiptDraft[] = [
        {
          verb: "action.proposed",
          actionId,
          actorType: "agent",
          actorId: agent.agentId,
          payloadSha256,
          subjectRef,
          body: {
            action: input.action,
            risk: evaluation.effectiveRisk,
            decision: evaluation.decision,
            policyReason: evaluation.reason,
            ...(input.runId ? { runId: input.runId } : {}),
            ...(rationaleSha256 ? { rationaleSha256 } : {}),
            ...(proposedTraceRef ? { traceRef: proposedTraceRef } : {}),
          },
        },
      ];

      let warrant: string | undefined;
      if (status === "denied") {
        receiptDrafts.push({
          verb: "action.denied",
          actionId,
          actorType: "system",
          actorId: "action-ledger.policy",
          payloadSha256,
          subjectRef,
          body: {
            reason: evaluation.reason,
            ...(evaluation.blockingSwitchId ? { switchId: evaluation.blockingSwitchId } : {}),
          },
        });
      } else if (status === "approved") {
        const warrantId = newId("warrant");
        await client.query(
          `INSERT INTO al_warrants (id, org_id, action_id, payload_sha256, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [warrantId, agent.orgId, actionId, payloadSha256, expiresAt, createdAt],
        );
        warrant = signWarrantRow({
          id: warrantId,
          action_id: actionId,
          org_id: agent.orgId,
          agent_id: agent.agentId,
          action: input.action,
          payload_sha256: payloadSha256,
          created_at: createdAt,
          expires_at: expiresAt,
        });
        receiptDrafts.push({
          verb: "action.warrant_issued",
          actionId,
          actorType: "system",
          actorId: "action-ledger.policy",
          payloadSha256,
          subjectRef,
          body: { warrantId, mode: "auto", expiresAt: expiresAt.toISOString() },
        });
      }

      const writtenReceipts = await appendReceiptsBatchTx(
        client,
        agent.orgId,
        receiptDrafts,
        hasPositiveAmount ? { orgLedgerLockHeld: true } : {},
      );
      const latestReceipt = writtenReceipts[writtenReceipts.length - 1]!;

      return {
        action: rowToAction(actionRow),
        ...(warrant ? { warrant } : {}),
        receipt: latestReceipt,
        replayed: false,
        slackChannelId: status === "pending_approval" ? slackChannelId : null,
      };
    });

    if (!result.replayed) {
      emitOrgEvent(agent.orgId, "action.proposed", {
        actionId: result.action.id,
        status: result.action.status,
      });
      if (result.slackChannelId && cfg.slack) {
        try {
          const posted = await cfg.slack.postApprovalCard({
            orgId: agent.orgId,
            channelId: result.slackChannelId,
            action: result.action,
          });
          if (posted) {
            const decidedDuringPost = await withOrgTx(cfg.pool, agent.orgId, async (client) => {
              const saved = await client.query<ActionRow>(
                `UPDATE al_actions SET slack_channel = $3, slack_ts = $4
                 WHERE org_id = $1 AND id = $2
                 RETURNING *`,
                [agent.orgId, result.action.id, posted.channel, posted.ts],
              );
              const updatedRow = saved.rows[0];
              if (!updatedRow || updatedRow.status === "pending_approval") return null;
              const decRes = await client.query<{
                verdict: "approve" | "decline";
                decline_reason: string | null;
                approver_label: string;
              }>(
                `SELECT d.verdict, d.decline_reason,
                        COALESCE(NULLIF(u.name, ''), NULLIF(u.email, ''), d.approver_user_id) AS approver_label
                 FROM al_decisions d
                 LEFT JOIN "user" u ON u.id = d.approver_user_id
                 WHERE d.org_id = $1 AND d.action_id = $2
                 LIMIT 1`,
                [agent.orgId, result.action.id],
              );
              const dec = decRes.rows[0];
              if (!dec) return null;
              return { action: rowToAction(updatedRow), decision: dec };
            });
            if (decidedDuringPost) {
              await cfg.slack.updateDecisionCard({
                channel: posted.channel,
                ts: posted.ts,
                action: decidedDuringPost.action,
                verdict: decidedDuringPost.decision.verdict,
                approverLabel: decidedDuringPost.decision.approver_label,
                declineReason: decidedDuringPost.decision.decline_reason,
              });
            }
          }
        } catch {}
      }
    }

    return {
      action: result.action,
      ...(result.warrant ? { warrant: result.warrant } : {}),
      receipt: result.receipt,
      replayed: result.replayed,
    };
  }

  async function decideAction(
    human: HumanPrincipal,
    orgId: string,
    actionId: string,
    input: DecideActionInput,
    meta: {
      channel: "cockpit" | "slack";
      expectedSlackChannel?: string;
      expectedSlackTs?: string;
    } = { channel: "cockpit" },
  ): Promise<{ action: ActionView; receipt: ReceiptRecord }> {
    await requireMember(orgId, human, ["owner", "admin", "approver"]);

    const isPenalizedDecline = input.verdict === "decline" && input.declineReason !== "timing_only";

    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      if (isPenalizedDecline) {
        await acquirePolicyLockTx(client, orgId);
      }
      await sweepOrgTx(client, orgId);

      const res = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [orgId, actionId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found in this organization.",
          retryable: false,
          next_action: "Refresh the queue to view active actions.",
        });
      }
      if (row.status !== "pending_approval") {
        throw new ServiceError(409, {
          code: "action_already_decided",
          message: `Action is already '${row.status}' and can no longer be decided.`,
          retryable: false,
          next_action: "No further action required; inspect the receipt ledger.",
          details: { status: row.status },
        });
      }
      if (row.payload_sha256 !== input.payloadSha256) {
        throw new ServiceError(409, {
          code: "payload_digest_mismatch",
          message: "Submitted payloadSha256 does not match the stored action digest.",
          retryable: false,
          next_action: "Reload the action details and verify the exact payload before voting.",
        });
      }
      if (meta.channel === "slack") {
        if (row.slack_channel && row.slack_channel !== meta.expectedSlackChannel) {
          throw new ServiceError(403, {
            code: "slack_channel_mismatch",
            message: "Slack interaction channel does not match the original approval card.",
            retryable: false,
            next_action: "Use the original Slack approval card or Cockpit.",
          });
        }
        if (row.slack_ts && row.slack_ts !== meta.expectedSlackTs) {
          throw new ServiceError(403, {
            code: "slack_message_mismatch",
            message: "Slack interaction message does not match the original approval card.",
            retryable: false,
            next_action: "Use the original Slack approval card or Cockpit.",
          });
        }
      }

      if (input.verdict === "approve") {
        const switches = await loadActiveSwitchesTx(client, orgId);
        const blocking = findBlockingSwitch(switches, row.agent_id, row.action);
        if (blocking) {
          throw new ServiceError(409, {
            code: "kill_switch_active",
            message: `Cannot approve while kill switch (${blocking.scope}) is active: ${blocking.reason}`,
            retryable: false,
            next_action: "Release the active kill switch before approving actions.",
            details: { switchId: blocking.id, scope: blocking.scope },
          });
        }
      }

      const ts = now();
      const decisionId = newId("decision");
      await client.query(
        `INSERT INTO al_decisions
         (id, org_id, action_id, payload_sha256, verdict, approver_user_id, channel, decline_reason, note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          decisionId,
          orgId,
          actionId,
          row.payload_sha256,
          input.verdict,
          human.userId,
          meta.channel,
          input.declineReason ?? null,
          input.note ?? null,
          ts,
        ],
      );

      const nextStatus: ActionStatus = input.verdict === "approve" ? "approved" : "denied";
      const updated = await client.query<ActionRow>(
        `UPDATE al_actions SET status = $3, updated_at = $4 WHERE org_id = $1 AND id = $2 RETURNING *`,
        [orgId, actionId, nextStatus, ts],
      );
      const nextRow = updated.rows[0]!;

      let receipt: ReceiptRecord;
      let demoted: { version: number; reason: string } | null = null;
      if (input.verdict === "approve") {
        const warrantId = newId("warrant");
        const warrantExp = new Date(Math.max(row.expires_at.getTime(), ts.getTime() + 15 * 60_000));
        await client.query(
          `INSERT INTO al_warrants (id, org_id, action_id, payload_sha256, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [warrantId, orgId, actionId, row.payload_sha256, warrantExp, ts],
        );
        const approvedReceipts = await appendReceiptsBatchTx(client, orgId, [
          {
            verb: "action.approved",
            actionId,
            actorType: "human",
            actorId: human.userId,
            payloadSha256: row.payload_sha256,
            subjectRef: row.subject_ref,
            body: { decisionId, channel: meta.channel },
          },
          {
            verb: "action.warrant_issued",
            actionId,
            actorType: "system",
            actorId: "action-ledger.approvals",
            payloadSha256: row.payload_sha256,
            subjectRef: row.subject_ref,
            body: { warrantId, mode: "human_approved", expiresAt: warrantExp.toISOString() },
          },
        ]);
        receipt = approvedReceipts[approvedReceipts.length - 1]!;
      } else {
        receipt = await appendReceiptTx(client, {
          orgId,
          verb: "action.declined",
          actionId,
          actorType: "human",
          actorId: human.userId,
          payloadSha256: row.payload_sha256,
          subjectRef: row.subject_ref,
          body: {
            decisionId,
            channel: meta.channel,
            ...(input.declineReason ? { declineReason: input.declineReason } : {}),
          },
        });
        if (isPenalizedDecline) {
          demoted = await hooks.enforceAutoDemotionTx(client, orgId, row.agent_id, row.action, {
            orgLedgerLockHeld: true,
          });
        }
      }

      return {
        action: rowToAction(nextRow),
        receipt,
        slackChannel: row.slack_channel,
        slackTs: row.slack_ts,
        demoted,
      };
    });

    emitOrgEvent(orgId, `action.${input.verdict}d`, {
      actionId,
      status: out.action.status,
    });
    if (out.demoted) {
      emitOrgEvent(orgId, "policy.updated", {
        version: out.demoted.version,
        reason: out.demoted.reason,
      });
    }

    if (out.slackChannel && out.slackTs && cfg.slack) {
      try {
        await cfg.slack.updateDecisionCard({
          channel: out.slackChannel,
          ts: out.slackTs,
          action: out.action,
          verdict: input.verdict,
          approverLabel: human.name || human.email || human.userId,
          declineReason: input.declineReason ?? null,
        });
      } catch {}
    }

    return { action: out.action, receipt: out.receipt };
  }

  /**
   * Pre-flight warrant verification and atomic execution lease (`approved` -> `executing`).
   * Claims the single-use execution lease under `FOR UPDATE` so concurrent or retried workers
   * cannot both pass pre-flight and invoke external side effects twice.
   */
  async function verifyWarrantPreFlight(
    agent: AgentPrincipal,
    warrantToken: string,
  ): Promise<{ ok: true; actionId: string; warrantId: string; payloadSha256: string }> {
    const parsed = verifyWarrantToken(warrantToken, cfg.warrantSecret, {
      now: now(),
      expectedOrgId: agent.orgId,
    });
    if (!parsed.ok) {
      throw new ServiceError(403, {
        code: parsed.reason,
        message: `Execution warrant invalid: ${parsed.reason}.`,
        retryable: false,
        next_action: "Do not execute the side effect; propose a fresh action.",
      });
    }
    const { warrantId, actionId, agentId: warrantAgentId, action, payloadSha256 } = parsed.claims;
    return withOrgTx(cfg.pool, agent.orgId, async (client) => {
      const w = await client.query<{
        consumed_at: Date | null;
        expires_at: Date;
        action_status: ActionStatus;
        action_agent_id: string;
        action_name: string;
      }>(
        `SELECT w.consumed_at, w.expires_at, a.status AS action_status, a.agent_id AS action_agent_id, a.action AS action_name
         FROM al_warrants w
         JOIN al_actions a ON a.org_id = w.org_id AND a.id = w.action_id
         WHERE w.org_id = $1 AND w.id = $2 AND w.action_id = $3 AND w.payload_sha256 = $4
         FOR UPDATE OF a, w`,
        [agent.orgId, warrantId, actionId, payloadSha256],
      );
      const row = w.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "warrant_not_found",
          message: "Warrant does not exist for this organization.",
          retryable: false,
          next_action: "Abort execution; do not invoke external provider.",
        });
      }
      if (row.action_agent_id !== warrantAgentId || row.action_name !== action) {
        throw new ServiceError(403, {
          code: "warrant_claim_mismatch",
          message: "Warrant claims do not match the stored action record.",
          retryable: false,
          next_action: "Abort execution; do not invoke external provider.",
        });
      }
      const switches = await loadActiveSwitchesTx(client, agent.orgId);
      const blocking =
        findBlockingSwitch(switches, row.action_agent_id, row.action_name) ??
        findBlockingSwitch(switches, agent.agentId, row.action_name);
      if (blocking) {
        throw new ServiceError(409, {
          code: "kill_switch_active",
          message: `Execution blocked by active ${blocking.scope} kill switch: ${blocking.reason}`,
          retryable: false,
          next_action: "Abort execution immediately; do not invoke external provider.",
          details: { switchId: blocking.id, scope: blocking.scope },
        });
      }
      if (row.action_agent_id !== agent.agentId && !agent.scopes.includes("actions:proxy")) {
        throw new ServiceError(403, {
          code: "agent_mismatch",
          message: "Caller agent is not authorized to verify this warrant.",
          retryable: false,
          next_action: "Verify using the proposing agent or an actions:proxy key.",
        });
      }
      if (row.consumed_at !== null) {
        throw new ServiceError(409, {
          code: "warrant_already_consumed",
          message: "Single-use execution warrant has already been consumed.",
          retryable: false,
          next_action: "Do not execute again; read the existing receipt.",
        });
      }
      if (row.expires_at <= now()) {
        throw new ServiceError(409, {
          code: "warrant_expired",
          message: "Execution warrant has expired.",
          retryable: false,
          next_action: "Abort execution; propose a new action if still needed.",
        });
      }
      if (row.action_status === "executing") {
        throw new ServiceError(409, {
          code: "warrant_already_executing",
          message: "Execution warrant is already claimed by an in-flight worker.",
          retryable: false,
          next_action: "Do not execute again; wait for completion or reconcile after expiry.",
        });
      }
      if (row.action_status !== "approved") {
        throw new ServiceError(409, {
          code: "action_not_executable",
          message: `Action status is '${row.action_status}' and cannot be executed.`,
          retryable: false,
          next_action: "Abort execution; inspect the receipt ledger.",
        });
      }
      await client.query(
        `UPDATE al_actions SET status = 'executing', updated_at = $3
         WHERE org_id = $1 AND id = $2 AND status = 'approved'`,
        [agent.orgId, actionId, now()],
      );
      return { ok: true as const, actionId, warrantId, payloadSha256 };
    });
  }

  /** Atomically consumes the single-use warrant and seals the outcome receipt. */
  async function completeAction(
    agent: AgentPrincipal,
    actionId: string,
    input: CompleteActionInput,
  ): Promise<{ action: ActionView; receipt: ReceiptRecord }> {
    const parsed = verifyWarrantToken(input.warrant, cfg.warrantSecret, {
      now: now(),
      expectedOrgId: agent.orgId,
      expectedActionId: actionId,
    });
    if (!parsed.ok) {
      throw new ServiceError(403, {
        code: parsed.reason,
        message: `Execution warrant invalid: ${parsed.reason}.`,
        retryable: false,
        next_action: "Verify the warrant token or reconcile via Cockpit if the call already fired.",
      });
    }
    const { warrantId, agentId: warrantAgentId, payloadSha256 } = parsed.claims;

    const out = await withOrgTx(cfg.pool, agent.orgId, async (client) => {
      const ts = now();
      const actionRes = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [agent.orgId, actionId],
      );
      const actionRow = actionRes.rows[0];
      if (!actionRow) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID and organization scope.",
        });
      }
      if (
        actionRow.agent_id !== warrantAgentId ||
        (actionRow.agent_id !== agent.agentId && !agent.scopes.includes("actions:proxy"))
      ) {
        throw new ServiceError(403, {
          code: "agent_mismatch",
          message: "Caller agent is not authorized to complete this action.",
          retryable: false,
          next_action: "Complete the action using the proposing agent or an authorized proxy key.",
        });
      }
      if (actionRow.status !== "approved" && actionRow.status !== "executing") {
        const alreadySettled = actionRow.status === "succeeded" || actionRow.status === "failed";
        throw new ServiceError(409, {
          code: alreadySettled ? "warrant_already_consumed" : "action_not_executable",
          message: alreadySettled
            ? "Single-use warrant was already consumed for this action."
            : `Action is '${actionRow.status}' and can no longer be completed.`,
          retryable: false,
          next_action: "Inspect the receipt ledger or reconcile via Cockpit.",
          details: { status: actionRow.status },
        });
      }
      const switches = await loadActiveSwitchesTx(client, agent.orgId);
      const blocking =
        findBlockingSwitch(switches, actionRow.agent_id, actionRow.action) ??
        findBlockingSwitch(switches, agent.agentId, actionRow.action);
      if (blocking) {
        throw new ServiceError(409, {
          code: "kill_switch_active",
          message: `Completion blocked by active ${blocking.scope} kill switch: ${blocking.reason}`,
          retryable: false,
          next_action:
            "Release the kill switch or reconcile via Cockpit if external work already ran.",
          details: { switchId: blocking.id, scope: blocking.scope },
        });
      }

      const consumed = await client.query<{ id: string }>(
        `UPDATE al_warrants
         SET consumed_at = $4, outcome = $5, provider_ref = $6, error_code = $7, summary = $8
         WHERE id = $1 AND org_id = $2 AND action_id = $3 AND payload_sha256 = $9
           AND consumed_at IS NULL AND expires_at > $4
         RETURNING id`,
        [
          warrantId,
          agent.orgId,
          actionId,
          ts,
          input.outcome,
          input.providerRef ?? null,
          input.errorCode ?? null,
          input.summary ?? null,
          payloadSha256,
        ],
      );
      if (consumed.rows.length === 0) {
        throw new ServiceError(409, {
          code: "warrant_already_consumed",
          message:
            "Single-use warrant was already consumed, expired, or does not match this action.",
          retryable: false,
          next_action: "Read GET /v1/actions/:id to inspect the settled receipt.",
        });
      }

      const nextStatus: ActionStatus =
        input.outcome === "succeeded"
          ? "succeeded"
          : input.outcome === "failed"
            ? "failed"
            : "outcome_unknown";

      const completedOutcome = {
        status: input.outcome,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.providerRef ? { providerRef: input.providerRef } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        updatedAt: ts.toISOString(),
      };
      const updated = await client.query<ActionRow>(
        `UPDATE al_actions SET status = $3, outcome_json = $5, updated_at = $4
         WHERE org_id = $1 AND id = $2 AND status IN ('approved', 'executing')
         RETURNING *`,
        [agent.orgId, actionId, nextStatus, ts, JSON.stringify(completedOutcome)],
      );
      const row = updated.rows[0]!;
      const verb: ReceiptVerb =
        input.outcome === "succeeded"
          ? "action.succeeded"
          : input.outcome === "failed"
            ? "action.failed"
            : "action.outcome_unknown";

      const receipt = await appendReceiptTx(client, {
        orgId: agent.orgId,
        verb,
        actionId,
        actorType: "agent",
        actorId: agent.agentId,
        payloadSha256,
        subjectRef: row.subject_ref,
        body: {
          warrantId,
          outcome: input.outcome,
          ...(input.providerRef ? { providerRef: input.providerRef } : {}),
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        },
      });

      return { action: rowToAction(row), receipt };
    });

    emitOrgEvent(agent.orgId, "action.completed", {
      actionId,
      status: out.action.status,
    });

    return out;
  }

  async function reconcileAction(
    human: HumanPrincipal,
    orgId: string,
    actionId: string,
    input: ReconcileActionInput,
  ): Promise<{ action: ActionView; receipt: ReceiptRecord; reconciliationNote: string | null }> {
    await requireMember(orgId, human, ["owner", "admin", "approver"]);
    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      await sweepOrgTx(client, orgId);
      const res = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [orgId, actionId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID.",
        });
      }
      if (row.status !== "outcome_unknown") {
        throw new ServiceError(409, {
          code: "not_reconcilable",
          message: `Action status is '${row.status}'; only 'outcome_unknown' actions can be reconciled.`,
          retryable: false,
          next_action: "No reconciliation needed.",
        });
      }
      const ts = now();
      const updated = await client.query<ActionRow>(
        `UPDATE al_actions SET status = 'reconciled', updated_at = $3 WHERE org_id = $1 AND id = $2 RETURNING *`,
        [orgId, actionId, ts],
      );
      await client.query(
        `UPDATE al_warrants
         SET reconciliation_note = $3,
             provider_ref = COALESCE($4, provider_ref)
         WHERE org_id = $1 AND action_id = $2`,
        [orgId, actionId, input.note, input.providerRef ?? null],
      );
      const receipt = await appendReceiptTx(client, {
        orgId,
        verb: "action.reconciled",
        actionId,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: row.payload_sha256,
        subjectRef: row.subject_ref,
        body: {
          resolution: input.resolution,
          ...(input.providerRef ? { providerRef: input.providerRef } : {}),
        },
      });
      return { action: rowToAction(updated.rows[0]!), receipt, reconciliationNote: input.note };
    });
    emitOrgEvent(orgId, "action.reconciled", { actionId });
    return out;
  }

  async function getActionForAgent(
    agent: AgentPrincipal,
    actionId: string,
  ): Promise<{ action: ActionView; warrant?: string; receipts: ReceiptRecord[] }> {
    return withOrgTx(cfg.pool, agent.orgId, async (client) => {
      await sweepOrgTx(client, agent.orgId);
      const res = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 LIMIT 1`,
        [agent.orgId, actionId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID and organization scope.",
        });
      }
      const wRes = await client.query<{
        id: string;
        action_id: string;
        org_id: string;
        payload_sha256: string;
        created_at: Date;
        expires_at: Date;
        consumed_at: Date | null;
      }>(
        `SELECT id, action_id, org_id, payload_sha256, created_at, expires_at, consumed_at
         FROM al_warrants WHERE org_id = $1 AND action_id = $2 LIMIT 1`,
        [agent.orgId, actionId],
      );
      const rRes = await client.query<ReceiptRow>(
        `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq ASC`,
        [agent.orgId, actionId],
      );
      const wRow = wRes.rows[0];
      let warrant: string | undefined;
      if (
        row.status === "approved" &&
        wRow &&
        wRow.consumed_at === null &&
        wRow.expires_at > now() &&
        (row.agent_id === agent.agentId || agent.scopes.includes("actions:proxy"))
      ) {
        const switches = await loadActiveSwitchesTx(client, agent.orgId);
        const blocked =
          findBlockingSwitch(switches, row.agent_id, row.action) ??
          findBlockingSwitch(switches, agent.agentId, row.action);
        if (!blocked) {
          warrant = signWarrantRow({ ...wRow, agent_id: row.agent_id, action: row.action });
        }
      }
      return {
        action: rowToAction(row),
        ...(warrant ? { warrant } : {}),
        receipts: rRes.rows.map(rowToReceipt),
      };
    });
  }

  async function assertHumanMember(
    human: HumanPrincipal,
    orgId: string,
    allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[] = [
      "owner",
      "admin",
      "approver",
      "viewer",
    ],
  ): Promise<string> {
    return requireMember(orgId, human, allowedRoles);
  }

  async function getActionForHuman(
    human: HumanPrincipal,
    orgId: string,
    actionId: string,
  ): Promise<{ action: ActionView; receipts: ReceiptRecord[] }> {
    await requireMember(orgId, human, ["owner", "admin", "approver", "viewer"]);
    return withOrgTx(cfg.pool, orgId, async (client) => {
      await sweepOrgTx(client, orgId);
      const res = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 LIMIT 1`,
        [orgId, actionId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID and organization scope.",
        });
      }
      const rRes = await client.query<ReceiptRow>(
        `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq ASC`,
        [orgId, actionId],
      );
      return { action: rowToAction(row), receipts: rRes.rows.map(rowToReceipt) };
    });
  }

  const SWEEP_UNAFFECTED_STATUSES = new Set<ActionStatus>([
    "recorded",
    "succeeded",
    "failed",
    "denied",
    "reconciled",
  ]);

  async function listActionsForHuman(
    human: HumanPrincipal,
    orgId: string,
    opts: {
      status?: ActionStatus;
      attestation?: AttestationMode;
      policyViolation?: boolean;
      limit?: number;
    } = {},
  ): Promise<ActionView[]> {
    await requireMember(orgId, human, ["owner", "admin", "approver", "viewer"]);
    const skipSweep =
      (opts.status !== undefined && SWEEP_UNAFFECTED_STATUSES.has(opts.status)) ||
      opts.attestation === "agent_reported";
    return withOrgTx(cfg.pool, orgId, async (client) => {
      if (!skipSweep) {
        await sweepOrgTx(client, orgId);
      }
      const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
      const clauses = ["org_id = $1"];
      const params: unknown[] = [orgId];
      if (opts.status) {
        params.push(opts.status);
        clauses.push(`status = $${params.length}`);
      }
      if (opts.attestation) {
        params.push(opts.attestation);
        clauses.push(`attestation = $${params.length}`);
      }
      if (opts.policyViolation !== undefined) {
        params.push(opts.policyViolation);
        clauses.push(`policy_violation = $${params.length}`);
      }
      params.push(limit);
      const res = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT $${params.length}`,
        params,
      );
      return res.rows.map(rowToAction);
    });
  }

  async function verifyOrgReceiptsTx(
    client: pg.PoolClient,
    orgId: string,
  ): Promise<ChainVerificationResult> {
    const BATCH_SIZE = 500;
    let afterSeq = 0;
    let expectedPrevHash = GENESIS_PREV_HASH;
    let totalCount = 0;
    let headSeq = 0;
    const errors: ChainVerificationError[] = [];

    while (true) {
      const res = await client.query<ReceiptRow>(
        `SELECT * FROM al_receipts WHERE org_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
        [orgId, afterSeq, BATCH_SIZE],
      );
      if (res.rows.length === 0) break;
      const batch = res.rows.map(rowToReceipt);
      const check = verifyReceiptChain(batch, {
        expectedOrgId: orgId,
        startSeq: totalCount + 1,
        expectedPrevHash,
      });
      for (const err of check.errors) {
        errors.push({ index: totalCount + err.index, seq: err.seq, reason: err.reason });
      }
      totalCount += batch.length;
      headSeq = check.headSeq;
      expectedPrevHash = check.headHash;
      afterSeq = batch[batch.length - 1]!.seq;
      if (batch.length < BATCH_SIZE) break;
    }

    return {
      ok: errors.length === 0,
      count: totalCount,
      orgId,
      headSeq,
      headHash: expectedPrevHash,
      errors,
    };
  }

  async function listReceipts(
    orgId: string,
    opts: { actionId?: string; limit?: number; afterSeq?: number } = {},
  ): Promise<ReceiptRecord[]> {
    return withOrgTx(cfg.pool, orgId, async (client) => {
      const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
      const res = opts.actionId
        ? await client.query<ReceiptRow>(
            `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq ASC LIMIT $3`,
            [orgId, opts.actionId, limit],
          )
        : await client.query<ReceiptRow>(
            `SELECT * FROM al_receipts WHERE org_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
            [orgId, opts.afterSeq ?? 0, limit],
          );
      return res.rows.map(rowToReceipt);
    });
  }

  /**
   * Lists a page of receipts plus chain head summary in a single transaction.
   * Defaults to an O(1) index-only head summary (gapless append-only `al_receipts`),
   * and runs full O(N) cryptographic chain verification when `verify: true` is passed.
   */
  async function listReceiptsWithSummary(
    orgId: string,
    opts: { actionId?: string; limit?: number; afterSeq?: number; verify?: boolean } = {},
  ): Promise<{ receipts: ReceiptRecord[]; verification: ChainVerificationResult }> {
    return withOrgTx(cfg.pool, orgId, async (client) => {
      const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
      const res = opts.actionId
        ? await client.query<ReceiptRow>(
            `SELECT * FROM al_receipts WHERE org_id = $1 AND action_id = $2 ORDER BY seq ASC LIMIT $3`,
            [orgId, opts.actionId, limit],
          )
        : await client.query<ReceiptRow>(
            `SELECT * FROM al_receipts WHERE org_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
            [orgId, opts.afterSeq ?? 0, limit],
          );
      const receipts = res.rows.map(rowToReceipt);

      if (opts.verify) {
        const verification = await verifyOrgReceiptsTx(client, orgId);
        return { receipts, verification };
      }

      const head = await client.query<{ seq: string; hash: string }>(
        `SELECT seq, hash FROM al_receipts WHERE org_id = $1 ORDER BY seq DESC LIMIT 1`,
        [orgId],
      );
      const headRow = head.rows[0];
      const headSeq = headRow ? Number(headRow.seq) : 0;
      return {
        receipts,
        verification: {
          ok: true,
          count: headSeq,
          orgId,
          headSeq,
          headHash: headRow?.hash ?? GENESIS_PREV_HASH,
          errors: [],
        },
      };
    });
  }

  async function verifyOrgReceipts(orgId: string): Promise<ChainVerificationResult> {
    return withOrgTx(cfg.pool, orgId, (client) => verifyOrgReceiptsTx(client, orgId));
  }

  async function engageKillSwitch(
    human: HumanPrincipal,
    orgId: string,
    input: KillSwitchInput,
  ): Promise<{ id: string; receipt: ReceiptRecord }> {
    await requireMember(orgId, human, ["owner", "admin"]);
    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      const id = newId("killSwitch");
      await client.query(
        `INSERT INTO al_kill_switches (id, org_id, scope, target, reason, engaged_by, engaged_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, orgId, input.scope, input.target ?? null, input.reason, human.userId, now()],
      );
      const receipt = await appendReceiptTx(client, {
        orgId,
        verb: "kill_switch.engaged",
        actionId: null,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: null,
        subjectRef: null,
        body: { switchId: id, scope: input.scope, target: input.target ?? null },
      });
      return { id, receipt };
    });
    emitOrgEvent(orgId, "kill_switch.engaged", { switchId: out.id, scope: input.scope });
    return out;
  }

  async function releaseKillSwitch(
    human: HumanPrincipal,
    orgId: string,
    switchId: string,
  ): Promise<{ id: string; receipt: ReceiptRecord }> {
    await requireMember(orgId, human, ["owner", "admin"]);
    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      const res = await client.query<{ id: string; scope: string; target: string | null }>(
        `UPDATE al_kill_switches
         SET released_by = $3, released_at = $4
         WHERE org_id = $1 AND id = $2 AND released_at IS NULL
         RETURNING id, scope, target`,
        [orgId, switchId, human.userId, now()],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "kill_switch_not_found",
          message: "Active kill switch not found.",
          retryable: false,
          next_action: "List active switches to verify the ID.",
        });
      }
      const receipt = await appendReceiptTx(client, {
        orgId,
        verb: "kill_switch.released",
        actionId: null,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: null,
        subjectRef: null,
        body: { switchId: row.id, scope: row.scope, target: row.target },
      });
      return { id: row.id, receipt };
    });
    emitOrgEvent(orgId, "kill_switch.released", { switchId });
    return out;
  }

  async function updatePolicy(
    human: HumanPrincipal,
    orgId: string,
    rules: PolicyDocument["rules"],
  ): Promise<{ policy: PolicyDocument; receipt: ReceiptRecord }> {
    await requireMember(orgId, human, ["owner", "admin"]);
    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      await acquirePolicyLockTx(client, orgId);
      const cur = await client.query<{ version: number }>(
        `SELECT COALESCE(MAX(version), 0) AS version FROM al_policies WHERE org_id = $1`,
        [orgId],
      );
      const nextVersion = Number(cur.rows[0]?.version ?? 0) + 1;
      await client.query(
        `UPDATE al_policies SET active = FALSE WHERE org_id = $1 AND active = TRUE`,
        [orgId],
      );
      await client.query(
        `INSERT INTO al_policies (id, org_id, version, rules_json, active, updated_by, created_at)
         VALUES ($1, $2, $3, $4, TRUE, $5, $6)`,
        [newId("policy"), orgId, nextVersion, JSON.stringify(rules), human.userId, now()],
      );
      const receipt = await appendReceiptTx(client, {
        orgId,
        verb: "policy.updated",
        actionId: null,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: null,
        subjectRef: null,
        body: { policyVersion: nextVersion, ruleCount: rules.length },
      });
      return { policy: { version: nextVersion, rules }, receipt };
    });
    emitOrgEvent(orgId, "policy.updated", { version: out.policy.version });
    return out;
  }

  async function createApiKey(
    human: HumanPrincipal,
    orgId: string,
    input: { name: string; agentId: string; env?: "live" | "dev" | undefined },
  ): Promise<{
    id: string;
    rawKey: string;
    prefix: string;
    agentId: string;
    receipt: ReceiptRecord;
  }> {
    await requireMember(orgId, human, ["owner", "admin"]);
    const id = newId("apiKey");
    const key = generateApiKeyToken(input.env ?? "live");
    const receipt = await withOrgTx(cfg.pool, orgId, async (client) => {
      await client.query(
        `INSERT INTO al_api_keys (id, org_id, name, agent_id, key_prefix, key_hash, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, orgId, input.name, input.agentId, key.prefix, key.hash, human.userId],
      );
      return appendReceiptTx(client, {
        orgId,
        verb: "api_key.created",
        actionId: null,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: null,
        subjectRef: null,
        body: { keyId: id, agentId: input.agentId, prefix: key.prefix, name: input.name },
      });
    });
    return { id, rawKey: key.rawKey, prefix: key.prefix, agentId: input.agentId, receipt };
  }

  async function revokeApiKey(
    human: HumanPrincipal,
    orgId: string,
    keyId: string,
  ): Promise<{ id: string; receipt: ReceiptRecord }> {
    await requireMember(orgId, human, ["owner", "admin"]);
    const out = await withOrgTx(cfg.pool, orgId, async (client) => {
      const res = await client.query<{ id: string; agent_id: string; key_prefix: string }>(
        `UPDATE al_api_keys
         SET revoked_at = $3
         WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL
         RETURNING id, agent_id, key_prefix`,
        [orgId, keyId, now()],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "api_key_not_found",
          message: "Active API key not found.",
          retryable: false,
          next_action: "Refresh controls to view active API keys.",
        });
      }
      const receipt = await appendReceiptTx(client, {
        orgId,
        verb: "api_key.revoked",
        actionId: null,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: null,
        subjectRef: null,
        body: { keyId: row.id, agentId: row.agent_id, prefix: row.key_prefix },
      });
      return { id: row.id, receipt };
    });
    emitOrgEvent(orgId, "api_key.revoked", { keyId });
    return out;
  }

  async function listOrgsForHuman(human: HumanPrincipal) {
    if (human.authSource === "console_oidc") {
      if (!human.consoleOrgId || (human.orgRole !== "owner" && human.orgRole !== "admin")) {
        return [];
      }
      const res =
        human.mappedOrgId !== undefined
          ? await cfg.pool.query<{ id: string; slug: string; name: string }>(
              `SELECT id, slug, name FROM al_orgs WHERE id = $1 LIMIT 1`,
              [human.mappedOrgId],
            )
          : await cfg.pool.query<{ id: string; slug: string; name: string }>(
              `SELECT id, slug, name FROM al_orgs WHERE id = $1 OR slug = $1 ORDER BY created_at ASC LIMIT 1`,
              [human.consoleOrgId],
            );
      return res.rows.map((row) => ({ ...row, role: human.orgRole! }));
    }
    const res = await cfg.pool.query<{ id: string; slug: string; name: string; role: string }>(
      `SELECT id, slug, name, role FROM al_list_user_orgs($1)`,
      [human.userId],
    );
    return res.rows;
  }

  async function getControlsForHuman(human: HumanPrincipal, orgId: string) {
    await requireMember(orgId, human, ["owner", "admin", "approver", "viewer"]);
    return withOrgTx(cfg.pool, orgId, async (client) => {
      const policy = await loadActivePolicyTx(client, orgId);
      const switches = await loadActiveSwitchesTx(client, orgId);
      const keys = await client.query<{
        id: string;
        name: string;
        agent_id: string;
        key_prefix: string;
        revoked_at: Date | null;
        created_at: Date;
      }>(
        `SELECT id, name, agent_id, key_prefix, revoked_at, created_at
         FROM al_api_keys WHERE org_id = $1 ORDER BY created_at DESC`,
        [orgId],
      );
      return {
        policy,
        activeSwitches: switches,
        apiKeys: keys.rows.map((k) => ({
          id: k.id,
          name: k.name,
          agentId: k.agent_id,
          prefix: k.key_prefix,
          revokedAt: k.revoked_at?.toISOString() ?? null,
          createdAt: k.created_at.toISOString(),
        })),
      };
    });
  }

  const hooks = createHooksService({
    pool: cfg.pool,
    subjectPepper,
    now,
    rowToAction,
    rowToReceipt,
    loadEvalContextTx,
    loadActivePolicyTx,
    acquireOrgLedgerAndSpendLockTx,
    acquirePolicyLockTx,
    acquireIdempotencyLockTx,
    appendReceiptTx,
    requireMember,
    emitOrgEvent,
  });

  async function getExecutiveBrief(human: HumanPrincipal, orgId: string) {
    await requireMember(orgId, human, ["owner", "admin", "approver", "viewer"]);
    return withOrgTx(cfg.pool, orgId, async (client) => {
      const policy = await loadActivePolicyTx(client, orgId);
      const counts = await client.query<{ status: string; count: string }>(
        `SELECT status, COUNT(*)::text AS count FROM al_actions WHERE org_id = $1 GROUP BY status`,
        [orgId],
      );
      const violationRes = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM al_actions WHERE org_id = $1 AND policy_violation = TRUE`,
        [orgId],
      );
      const fbCounts = await client.query<{ signal: string; count: string }>(
        `SELECT signal, COUNT(*)::text AS count FROM al_feedback WHERE org_id = $1 GROUP BY signal`,
        [orgId],
      );
      const autonomyRollup = await hooks.computeAutonomyRollupTx(client, orgId, policy);
      const decisions = await client.query<{
        id: string;
        action_id: string;
        verdict: string;
        channel: string;
        decline_reason: string | null;
        created_at: Date;
        action: string;
        target: string;
        approver_name: string;
      }>(
        `SELECT d.id, d.action_id, d.verdict, d.channel, d.decline_reason, d.created_at,
                a.action, a.target,
                COALESCE(NULLIF(u.name, ''), NULLIF(u.email, ''), d.approver_user_id) AS approver_name
         FROM al_decisions d
         JOIN al_actions a ON a.id = d.action_id AND a.org_id = d.org_id
         LEFT JOIN "user" u ON u.id = d.approver_user_id
         WHERE d.org_id = $1
         ORDER BY d.created_at DESC
         LIMIT 25`,
        [orgId],
      );
      return {
        counts: Object.fromEntries(counts.rows.map((r) => [r.status, Number(r.count)])),
        policyViolations: Number(violationRes.rows[0]?.count ?? 0),
        feedbackCounts: Object.fromEntries(fbCounts.rows.map((r) => [r.signal, Number(r.count)])),
        autonomyRollup,
        notableDecisions: decisions.rows.map((d) => ({
          id: d.id,
          actionId: d.action_id,
          verdict: d.verdict,
          channel: d.channel,
          declineReason: d.decline_reason,
          action: d.action,
          target: d.target,
          actorLabel: d.approver_name,
          createdAt: d.created_at.toISOString(),
        })),
      };
    });
  }

  async function resolveSlackApprover(
    orgId: string,
    slackUserId: string,
    teamId?: string,
  ): Promise<HumanPrincipal | null> {
    const res = await cfg.pool.query<{
      id: string;
      email: string;
      name: string;
      role: string;
      slack_team_id: string | null;
    }>(`SELECT id, email, name, role, slack_team_id FROM al_lookup_slack_approver($1, $2)`, [
      orgId,
      slackUserId,
    ]);
    const row = res.rows[0];
    if (!row) return null;
    if (row.slack_team_id && row.slack_team_id !== teamId) return null;
    return { kind: "human", userId: row.id, email: row.email, name: row.name };
  }

  /** Side-effect-free dry-run evaluation (zero DB writes, receipts, Slack posts, or warrants). */
  async function previewAction(agent: AgentPrincipal, input: ProposeActionInput) {
    const payloadObj = {
      action: input.action,
      target: input.target,
      input: input.input,
      amountCents: input.amountCents ?? null,
      currency: input.currency ?? null,
    };
    const payloadSha256 = canonicalDigest(DIGEST_DOMAINS.actionPayload, payloadObj);
    const hasPositiveAmount = input.amountCents !== undefined && input.amountCents > 0;
    return withOrgTx(cfg.pool, agent.orgId, async (client) => {
      const { policy, activeSwitches, dailyAutoSpendCents } = await loadEvalContextTx(
        client,
        agent.orgId,
        {
          includeDailySpend: hasPositiveAmount,
          nowTs: now(),
        },
      );
      const evaluation = evaluatePolicy({
        action: input.action,
        risk: input.risk,
        agentId: agent.agentId,
        ...(input.requireApproval ? { requireApproval: true } : {}),
        ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
        dailyAutoSpendCents,
        policy,
        activeSwitches,
      });
      return {
        dryRun: true as const,
        payloadSha256,
        policyVersion: policy.version,
        evaluation,
      };
    });
  }

  /** Read-only pending-approval attention summary strictly scoped to `orgId`. */
  async function getAttentionSummary(orgId: string): Promise<AttentionSummary> {
    const ts = now();
    return withOrgTx(cfg.pool, orgId, async (client) => {
      const res = await client.query<{ pending_count: string }>(
        `SELECT COUNT(*)::text AS pending_count
         FROM al_actions
         WHERE org_id = $1
           AND status = 'pending_approval'
           AND expires_at > $2`,
        [orgId, ts],
      );
      return {
        orgId,
        pendingCount: Number(res.rows[0]?.pending_count ?? 0),
        generatedAt: ts.toISOString(),
      };
    });
  }

  return {
    events,
    bootstrapOrg,
    previewAction,
    proposeAction,
    recordAction: hooks.recordAction,
    updateActionOutcome: hooks.updateActionOutcome,
    recordFeedback: hooks.recordFeedback,
    listFeedback: hooks.listFeedback,
    decideAction,
    verifyWarrantPreFlight,
    completeAction,
    reconcileAction,
    getActionForAgent,
    getActionForHuman,
    getAttentionSummary,
    assertHumanMember,
    listActionsForHuman,
    listReceipts,
    listReceiptsWithSummary,
    verifyOrgReceipts,
    engageKillSwitch,
    releaseKillSwitch,
    updatePolicy,
    createApiKey,
    revokeApiKey,
    listOrgsForHuman,
    getControlsForHuman,
    getExecutiveBrief,
    resolveSlackApprover,
  };
}

export type ActionLedgerService = ReturnType<typeof createActionLedgerService>;
