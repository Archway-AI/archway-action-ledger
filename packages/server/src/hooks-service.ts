import {
  DIGEST_DOMAINS,
  canonicalDigest,
  evaluatePolicy,
  hashSubjectRef,
  matchActionPattern,
  newId,
  summarizeAgentAutonomy,
  type ActionOutcome,
  type AgentAutonomySummary,
  type AttestationMode,
  type AutonomyRung,
  type FeedbackEntry,
  type FeedbackReasonCode,
  type FeedbackSignal,
  type PolicyDocument,
  type ReceiptActorType,
  type ReceiptRecord,
  type ReceiptVerb,
  type RecordActionInput,
  type RecordFeedbackInput,
  type TraceRef,
  type UpdateOutcomeInput,
} from "@archwayai/action-ledger-core";
import type pg from "pg";
import type { AgentPrincipal, HumanPrincipal } from "./auth.ts";
import { withOrgTx } from "./db/client.ts";
import {
  ServiceError,
  type ActionRow,
  type ActionView,
  type EvalContext,
  type ReceiptRow,
} from "./service.ts";

export interface HooksServiceDeps {
  readonly pool: pg.Pool;
  readonly subjectPepper: string;
  readonly now: () => Date;
  readonly rowToAction: (r: ActionRow) => ActionView;
  readonly rowToReceipt: (r: ReceiptRow) => ReceiptRecord;
  readonly loadEvalContextTx: (
    client: pg.PoolClient,
    orgId: string,
    opts: {
      readonly includeDailySpend: boolean;
      readonly includeSlackChannel?: boolean;
      readonly nowTs: Date;
    },
  ) => Promise<EvalContext>;
  readonly loadActivePolicyTx: (client: pg.PoolClient, orgId: string) => Promise<PolicyDocument>;
  readonly acquireOrgLedgerAndSpendLockTx: (client: pg.PoolClient, orgId: string) => Promise<void>;
  readonly acquirePolicyLockTx: (client: pg.PoolClient, orgId: string) => Promise<void>;
  readonly acquireIdempotencyLockTx: (
    client: pg.PoolClient,
    orgId: string,
    idempotencyKey: string,
  ) => Promise<void>;
  readonly appendReceiptTx: (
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
  ) => Promise<ReceiptRecord>;
  readonly requireMember: (
    orgId: string,
    human: HumanPrincipal,
    allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[],
  ) => Promise<"owner" | "admin" | "approver" | "viewer">;
  readonly emitOrgEvent: (orgId: string, type: string, payload: Record<string, unknown>) => void;
}

function receiptTraceRef(trace: TraceRef | undefined | null): Record<string, string> | undefined {
  if (!trace) return undefined;
  const out: Record<string, string> = {};
  if (trace.provider) out["provider"] = trace.provider;
  if (trace.traceId) out["traceId"] = trace.traceId;
  if (trace.spanId) out["spanId"] = trace.spanId;
  return Object.keys(out).length > 0 ? out : undefined;
}

async function computeAutonomyRollupTx(
  client: pg.PoolClient,
  orgId: string,
  policy: PolicyDocument,
): Promise<AgentAutonomySummary[]> {
  const res = await client.query<{
    agent_id: string;
    agent_name: string | null;
    action: string;
    total_actions: string;
    observed_only: boolean;
    clean_approvals: string;
    penalized_declines: string;
    reinforcements: string;
    directions: string;
    penalized_corrections: string;
    rollbacks: string;
  }>(
    `SELECT
       a.agent_id,
       MAX(a.agent_name) AS agent_name,
       a.action,
       COUNT(DISTINCT a.id)::text AS total_actions,
       BOOL_AND(a.attestation = 'agent_reported') AS observed_only,
       COUNT(DISTINCT d.id) FILTER (WHERE d.verdict = 'approve')::text AS clean_approvals,
       COUNT(DISTINCT d.id) FILTER (WHERE d.verdict = 'decline' AND COALESCE(d.decline_reason, '') <> 'timing_only')::text AS penalized_declines,
       COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'reinforce')::text AS reinforcements,
       COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'direct')::text AS directions,
       COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'correct' AND COALESCE(f.reason_code, '') <> 'timing_only')::text AS penalized_corrections,
       COUNT(DISTINCT a.id) FILTER (WHERE a.outcome_json->>'status' IN ('reverted', 'negative'))::text AS rollbacks
     FROM al_actions a
     LEFT JOIN al_decisions d ON d.org_id = a.org_id AND d.action_id = a.id
     LEFT JOIN al_feedback f ON f.org_id = a.org_id AND f.action_id = a.id
     WHERE a.org_id = $1
     GROUP BY a.agent_id, a.action
     ORDER BY COUNT(DISTINCT a.id) DESC, a.action ASC
     LIMIT 30`,
    [orgId],
  );

  return res.rows.map((r) => {
    let bestMode: "auto" | "require_approval" | "deny" | null = null;
    let bestScore = -1;
    for (const rule of policy.rules) {
      const score = matchActionPattern(rule.action, r.action);
      if (score > bestScore) {
        bestScore = score;
        bestMode = rule.mode;
      }
    }
    const currentRung: AutonomyRung =
      bestMode === "auto"
        ? "policy_autonomous_capped"
        : r.observed_only && bestMode !== "require_approval"
          ? "shadow"
          : "human_approved";

    return summarizeAgentAutonomy({
      agentId: r.agent_id,
      agentName: r.agent_name,
      action: r.action,
      currentRung,
      totalActions: Number(r.total_actions),
      cleanApprovals: Number(r.clean_approvals),
      reinforcements: Number(r.reinforcements),
      directions: Number(r.directions),
      penalizedCorrections: Number(r.penalized_declines) + Number(r.penalized_corrections),
      rollbacks: Number(r.rollbacks),
    });
  });
}

export function createHooksService(deps: HooksServiceDeps) {
  const MODE_STRICTNESS: Record<string, number> = { auto: 0, require_approval: 1, deny: 2 };

  /**
   * Enforces automatic demotion in `al_policies` whenever a rollback or >15% drift
   * pushes a `policy_autonomous_capped` (mode: "auto") action to `auto_demoted`.
   * Callers MUST acquire `acquirePolicyLockTx` before `acquireOrgLedgerAndSpendLockTx`
   * (lock order: al_idem < al_policy < al_receipts) to guarantee deadlock freedom.
   */
  async function enforceAutoDemotionTx(
    client: pg.PoolClient,
    orgId: string,
    agentId: string,
    actionName: string,
    opts: { readonly orgLedgerLockHeld?: boolean } = {},
  ): Promise<{ version: number; reason: "rollback_detected" | "drift_threshold_exceeded" } | null> {
    const policy = await deps.loadActivePolicyTx(client, orgId);
    let bestRule: PolicyDocument["rules"][number] | undefined;
    let bestScore = -1;
    for (const rule of policy.rules) {
      const score = matchActionPattern(rule.action, actionName);
      if (
        score > bestScore ||
        (score === bestScore &&
          score > 0 &&
          bestRule !== undefined &&
          (MODE_STRICTNESS[rule.mode] ?? 1) > (MODE_STRICTNESS[bestRule.mode] ?? 1))
      ) {
        bestScore = score;
        bestRule = rule;
      }
    }
    if (!bestRule || bestRule.mode !== "auto") return null;

    const statsRes = await client.query<{
      agent_name: string | null;
      total_actions: string;
      clean_approvals: string;
      penalized_declines: string;
      reinforcements: string;
      directions: string;
      penalized_corrections: string;
      rollbacks: string;
    }>(
      `SELECT
         MAX(a.agent_name) AS agent_name,
         COUNT(DISTINCT a.id)::text AS total_actions,
         COUNT(DISTINCT d.id) FILTER (WHERE d.verdict = 'approve')::text AS clean_approvals,
         COUNT(DISTINCT d.id) FILTER (WHERE d.verdict = 'decline' AND COALESCE(d.decline_reason, '') <> 'timing_only')::text AS penalized_declines,
         COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'reinforce')::text AS reinforcements,
         COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'direct')::text AS directions,
         COUNT(DISTINCT f.id) FILTER (WHERE f.signal = 'correct' AND COALESCE(f.reason_code, '') <> 'timing_only')::text AS penalized_corrections,
         COUNT(DISTINCT a.id) FILTER (WHERE a.outcome_json->>'status' IN ('reverted', 'negative'))::text AS rollbacks
       FROM al_actions a
       LEFT JOIN al_decisions d ON d.org_id = a.org_id AND d.action_id = a.id
       LEFT JOIN al_feedback f ON f.org_id = a.org_id AND f.action_id = a.id
       WHERE a.org_id = $1 AND a.agent_id = $2 AND a.action = $3`,
      [orgId, agentId, actionName],
    );
    const r = statsRes.rows[0];
    if (!r) return null;

    const summary = summarizeAgentAutonomy({
      agentId,
      agentName: r.agent_name,
      action: actionName,
      currentRung: "policy_autonomous_capped",
      totalActions: Number(r.total_actions),
      cleanApprovals: Number(r.clean_approvals),
      reinforcements: Number(r.reinforcements),
      directions: Number(r.directions),
      penalizedCorrections: Number(r.penalized_declines) + Number(r.penalized_corrections),
      rollbacks: Number(r.rollbacks),
    });
    if (
      summary.verdict.nextRung !== "auto_demoted" ||
      (summary.verdict.reason !== "rollback_detected" &&
        summary.verdict.reason !== "drift_threshold_exceeded")
    ) {
      return null;
    }

    const reason = summary.verdict.reason;
    const hasExactRule = policy.rules.some((rule) => rule.action === actionName);
    const nextRules: PolicyDocument["rules"] = hasExactRule
      ? policy.rules.map((rule) =>
          rule.action === actionName
            ? {
                ...rule,
                mode: "require_approval" as const,
                description: `Auto-demoted after ${reason}`,
              }
            : rule,
        )
      : [
          ...policy.rules,
          {
            action: actionName,
            mode: "require_approval" as const,
            description: `Auto-demoted after ${reason}`,
          },
        ];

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
       VALUES ($1, $2, $3, $4, TRUE, 'action-ledger.autonomy', $5)`,
      [newId("policy"), orgId, nextVersion, JSON.stringify(nextRules), deps.now()],
    );
    await deps.appendReceiptTx(client, {
      orgId,
      verb: "policy.updated",
      actionId: null,
      actorType: "system",
      actorId: "action-ledger.autonomy",
      payloadSha256: null,
      subjectRef: null,
      ...(opts.orgLedgerLockHeld ? { orgLedgerLockHeld: true } : {}),
      body: {
        policyVersion: nextVersion,
        ruleCount: nextRules.length,
        reason,
        demotedAction: actionName,
        agentId,
      },
    });
    return { version: nextVersion, reason };
  }

  /**
   * Single-call hook capture for pre-approved, auto-executed, or legacy-workflow actions.
   * Never mints a `war_v1` warrant; tags explicit `attestation` (`policy_auto` vs `agent_reported`)
   * and flags `policy_violation = true` when an active kill switch, `deny`, spend-cap breach,
   * or explicit non-wildcard `require_approval` rule was bypassed.
   */
  async function recordAction(
    agent: AgentPrincipal,
    input: RecordActionInput,
    opts: { idempotencyKey?: string } = {},
  ): Promise<{ action: ActionView; receipt: ReceiptRecord; replayed: boolean }> {
    const payloadObj = {
      action: input.action,
      target: input.target,
      input: input.input,
      amountCents: input.amountCents ?? null,
      currency: input.currency ?? null,
    };
    const payloadSha256 = canonicalDigest(DIGEST_DOMAINS.actionPayload, payloadObj);
    const subjectRef = input.subject
      ? hashSubjectRef(agent.orgId, input.subject, deps.subjectPepper)
      : null;
    const idemDigest = opts.idempotencyKey
      ? canonicalDigest(DIGEST_DOMAINS.idempotency, {
          kind: "record",
          action: input.action,
          target: input.target,
          payloadSha256,
          subjectRef,
          risk: input.risk,
          agentId: agent.agentId,
        })
      : null;

    const result = await withOrgTx(deps.pool, agent.orgId, async (client) => {
      if (opts.idempotencyKey) {
        await deps.acquireIdempotencyLockTx(client, agent.orgId, opts.idempotencyKey);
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
          return {
            action: deps.rowToAction(row),
            receipt: deps.rowToReceipt(rec.rows[0]!),
            replayed: true,
          };
        }
      }

      const isRollbackOutcome =
        input.outcome?.status === "reverted" || input.outcome?.status === "negative";
      if (isRollbackOutcome) {
        await deps.acquirePolicyLockTx(client, agent.orgId);
      }

      const hasPositiveAmount = input.amountCents !== undefined && input.amountCents > 0;
      if (hasPositiveAmount) {
        await deps.acquireOrgLedgerAndSpendLockTx(client, agent.orgId);
      }

      const ts = deps.now();
      const { policy, activeSwitches, dailyAutoSpendCents } = await deps.loadEvalContextTx(
        client,
        agent.orgId,
        {
          includeDailySpend: hasPositiveAmount,
          nowTs: ts,
        },
      );

      const evaluation = evaluatePolicy({
        action: input.action,
        risk: input.risk,
        agentId: agent.agentId,
        ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
        dailyAutoSpendCents,
        policy,
        activeSwitches,
      });

      const isExplicitRuleGate =
        evaluation.decision === "require_approval" &&
        evaluation.matchedRule !== undefined &&
        evaluation.matchedRule !== "*";
      const isPolicyViolation =
        evaluation.blockingSwitchId !== undefined ||
        evaluation.decision === "deny" ||
        isExplicitRuleGate;
      const attestation: AttestationMode =
        evaluation.decision === "auto" ? "policy_auto" : "agent_reported";
      const policyReason =
        evaluation.decision === "auto"
          ? evaluation.reason
          : isPolicyViolation
            ? evaluation.reason
            : "unmanaged_action_observed";

      const actionId = newId("action");
      const outcomePayload = {
        status: input.outcome?.status ?? "succeeded",
        ...(input.outcome?.summary ? { summary: input.outcome.summary } : {}),
        ...(input.outcome?.providerRef ? { providerRef: input.outcome.providerRef } : {}),
        ...(input.outcome?.errorCode ? { errorCode: input.outcome.errorCode } : {}),
        ...(input.outcome?.metrics ? { metrics: input.outcome.metrics } : {}),
        updatedAt: ts.toISOString(),
      };

      const inserted = await client.query<ActionRow>(
        `INSERT INTO al_actions
         (id, org_id, idempotency_key, idempotency_digest, action, target, input_json, payload_sha256,
          subject_ref, risk, amount_cents, currency, summary, rationale, attestation, trace_json,
          outcome_json, policy_violation, agent_id, agent_name, run_id, status, policy_reason,
          expires_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'recorded',$22,$23,$23,$23)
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
          JSON.stringify(outcomePayload),
          isPolicyViolation,
          agent.agentId,
          input.agentName ?? agent.name,
          input.runId ?? null,
          policyReason,
          ts,
        ],
      );
      const row = inserted.rows[0]!;
      const traceRef = receiptTraceRef(input.trace);
      const rationaleSha256 = input.rationale
        ? canonicalDigest(DIGEST_DOMAINS.rationale, input.rationale)
        : undefined;

      const receipt = await deps.appendReceiptTx(client, {
        orgId: agent.orgId,
        verb: "action.recorded",
        actionId,
        actorType: "agent",
        actorId: agent.agentId,
        payloadSha256,
        subjectRef,
        ...(hasPositiveAmount ? { orgLedgerLockHeld: true } : {}),
        body: {
          action: input.action,
          risk: evaluation.effectiveRisk,
          attestation,
          policyReason,
          policyViolation: isPolicyViolation,
          outcomeStatus: outcomePayload.status,
          ...(input.outcome?.providerRef ? { providerRef: input.outcome.providerRef } : {}),
          ...(input.runId ? { runId: input.runId } : {}),
          ...(rationaleSha256 ? { rationaleSha256 } : {}),
          ...(traceRef ? { traceRef } : {}),
        },
      });

      const demoted = isRollbackOutcome
        ? await enforceAutoDemotionTx(
            client,
            agent.orgId,
            agent.agentId,
            input.action,
            hasPositiveAmount ? { orgLedgerLockHeld: true } : {},
          )
        : null;

      return { action: deps.rowToAction(row), receipt, replayed: false, demoted };
    });

    if (!result.replayed) {
      deps.emitOrgEvent(agent.orgId, "action.recorded", {
        actionId: result.action.id,
        attestation: result.action.attestation,
        policyViolation: result.action.policyViolation,
      });
      if (result.demoted) {
        deps.emitOrgEvent(agent.orgId, "policy.updated", {
          version: result.demoted.version,
          reason: result.demoted.reason,
        });
      }
    }
    return { action: result.action, receipt: result.receipt, replayed: result.replayed };
  }

  /** Attaches or updates a delayed real-world outcome on any org action and appends a receipt. */
  async function updateActionOutcome(
    agent: AgentPrincipal,
    actionId: string,
    input: UpdateOutcomeInput,
  ): Promise<{ action: ActionView; receipt: ReceiptRecord }> {
    const isRollback = input.status === "reverted" || input.status === "negative";
    const out = await withOrgTx(deps.pool, agent.orgId, async (client) => {
      if (isRollback) {
        await deps.acquirePolicyLockTx(client, agent.orgId);
      }
      const existing = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [agent.orgId, actionId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID and organization scope.",
        });
      }
      if (row.agent_id !== agent.agentId && !agent.scopes.includes("actions:proxy")) {
        throw new ServiceError(403, {
          code: "agent_mismatch",
          message: "Caller agent is not authorized to update outcome for this action.",
          retryable: false,
          next_action: "Report outcomes using the originating agent or an actions:proxy key.",
        });
      }
      const ts = deps.now();
      const nextOutcome = {
        status: input.status,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.providerRef ? { providerRef: input.providerRef } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.metrics ? { metrics: input.metrics } : {}),
        updatedAt: ts.toISOString(),
      };
      const mergedTrace = input.trace
        ? row.trace_json
          ? { ...row.trace_json, ...input.trace }
          : { ...input.trace }
        : row.trace_json;
      const updated = await client.query<ActionRow>(
        `UPDATE al_actions
         SET outcome_json = $3, trace_json = $4, updated_at = $5
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        [
          agent.orgId,
          actionId,
          JSON.stringify(nextOutcome),
          mergedTrace ? JSON.stringify(mergedTrace) : null,
          ts,
        ],
      );
      const traceRef = receiptTraceRef(input.trace);
      const receipt = await deps.appendReceiptTx(client, {
        orgId: agent.orgId,
        verb: "action.outcome_updated",
        actionId,
        actorType: "agent",
        actorId: agent.agentId,
        payloadSha256: row.payload_sha256,
        subjectRef: row.subject_ref,
        body: {
          outcomeStatus: input.status,
          ...(input.providerRef ? { providerRef: input.providerRef } : {}),
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          ...(traceRef ? { traceRef } : {}),
        },
      });
      const demoted = isRollback
        ? await enforceAutoDemotionTx(client, agent.orgId, row.agent_id, row.action, {
            orgLedgerLockHeld: true,
          })
        : null;
      return { action: deps.rowToAction(updated.rows[0]!), receipt, demoted };
    });
    deps.emitOrgEvent(agent.orgId, "action.outcome_updated", {
      actionId,
      outcomeStatus: input.status,
    });
    if (out.demoted) {
      deps.emitOrgEvent(agent.orgId, "policy.updated", {
        version: out.demoted.version,
        reason: out.demoted.reason,
      });
    }
    return { action: out.action, receipt: out.receipt };
  }

  /** Human-only reinforcement / direction / correction attached to any action (gated or observed). */
  async function recordFeedback(
    human: HumanPrincipal,
    orgId: string,
    actionId: string,
    input: RecordFeedbackInput,
    opts: { channel?: "cockpit" | "slack" } = {},
  ): Promise<{ feedback: FeedbackEntry; receipt: ReceiptRecord }> {
    await deps.requireMember(orgId, human, ["owner", "admin", "approver"]);
    const channel = opts.channel ?? "cockpit";
    const canTriggerDrift =
      input.signal === "direct" ||
      (input.signal === "correct" && input.reasonCode !== "timing_only");
    const out = await withOrgTx(deps.pool, orgId, async (client) => {
      if (canTriggerDrift) {
        await deps.acquirePolicyLockTx(client, orgId);
      }
      const aRes = await client.query<ActionRow>(
        `SELECT * FROM al_actions WHERE org_id = $1 AND id = $2 LIMIT 1`,
        [orgId, actionId],
      );
      const actionRow = aRes.rows[0];
      if (!actionRow) {
        throw new ServiceError(404, {
          code: "action_not_found",
          message: "Action not found.",
          retryable: false,
          next_action: "Verify the action ID and organization scope.",
        });
      }
      const feedbackId = newId("feedback");
      const ts = deps.now();
      await client.query(
        `INSERT INTO al_feedback
         (id, org_id, action_id, author_user_id, channel, signal, reason_code, note, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          feedbackId,
          orgId,
          actionId,
          human.userId,
          channel,
          input.signal,
          input.reasonCode ?? null,
          input.note ?? null,
          ts,
        ],
      );
      const noteSha256 = input.note
        ? canonicalDigest(DIGEST_DOMAINS.feedbackNote, input.note)
        : undefined;
      const receipt = await deps.appendReceiptTx(client, {
        orgId,
        verb: "feedback.recorded",
        actionId,
        actorType: "human",
        actorId: human.userId,
        payloadSha256: actionRow.payload_sha256,
        subjectRef: actionRow.subject_ref,
        body: {
          feedbackId,
          signal: input.signal,
          channel,
          ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
          ...(noteSha256 ? { noteSha256 } : {}),
        },
      });
      const demoted = canTriggerDrift
        ? await enforceAutoDemotionTx(client, orgId, actionRow.agent_id, actionRow.action, {
            orgLedgerLockHeld: true,
          })
        : null;
      const feedback: FeedbackEntry = {
        id: feedbackId,
        actionId,
        action: actionRow.action,
        target: actionRow.target,
        agentId: actionRow.agent_id,
        agentName: actionRow.agent_name,
        runId: actionRow.run_id,
        attestation: actionRow.attestation,
        rationale: actionRow.rationale,
        trace: actionRow.trace_json,
        outcome: actionRow.outcome_json,
        signal: input.signal,
        reasonCode: input.reasonCode ?? null,
        note: input.note ?? null,
        channel,
        source: "feedback",
        createdAt: ts.toISOString(),
      };
      return { feedback, receipt, demoted };
    });
    deps.emitOrgEvent(orgId, "feedback.recorded", {
      actionId,
      feedbackId: out.feedback.id,
      signal: input.signal,
    });
    if (out.demoted) {
      deps.emitOrgEvent(orgId, "policy.updated", {
        version: out.demoted.version,
        reason: out.demoted.reason,
      });
    }
    return { feedback: out.feedback, receipt: out.receipt };
  }

  /** Lists combined human feedback (`al_feedback` + declined `al_decisions` with reason/note). */
  async function listFeedback(
    orgId: string,
    opts: {
      action?: string;
      agentId?: string;
      signal?: FeedbackSignal;
      limit?: number;
    } = {},
  ): Promise<FeedbackEntry[]> {
    return withOrgTx(deps.pool, orgId, async (client) => {
      const limit = Math.min(Math.max(opts.limit ?? 20, 1), 200);
      const conditions: string[] = [];
      const params: unknown[] = [orgId];
      if (opts.action) {
        if (opts.action.endsWith(".*")) {
          const escaped = opts.action
            .slice(0, -1)
            .replaceAll("\\", "\\\\")
            .replaceAll("%", "\\%")
            .replaceAll("_", "\\_");
          params.push(`${escaped}%`);
          conditions.push(`action LIKE $${params.length} ESCAPE '\\'`);
        } else {
          params.push(opts.action);
          conditions.push(`action = $${params.length}`);
        }
      }
      if (opts.agentId) {
        params.push(opts.agentId);
        conditions.push(`agent_id = $${params.length}`);
      }
      if (opts.signal) {
        params.push(opts.signal);
        conditions.push(`signal = $${params.length}`);
      }
      params.push(limit);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

      const res = await client.query<{
        id: string;
        action_id: string;
        action: string;
        target: string;
        agent_id: string;
        agent_name: string | null;
        run_id: string | null;
        attestation: AttestationMode;
        rationale: string | null;
        trace_json: TraceRef | null;
        outcome_json: ActionOutcome | null;
        signal: FeedbackSignal;
        reason_code: FeedbackReasonCode | null;
        note: string | null;
        channel: "cockpit" | "slack";
        source: "feedback" | "decline";
        created_at: Date;
      }>(
        `SELECT * FROM (
           SELECT f.id, f.action_id, a.action, a.target, a.agent_id, a.agent_name, a.run_id,
                  a.attestation, a.rationale, a.trace_json, a.outcome_json,
                  f.signal, f.reason_code, f.note, f.channel, 'feedback'::TEXT AS source, f.created_at
           FROM al_feedback f
           JOIN al_actions a ON a.org_id = f.org_id AND a.id = f.action_id
           WHERE f.org_id = $1
           UNION ALL
           SELECT d.id, d.action_id, a.action, a.target, a.agent_id, a.agent_name, a.run_id,
                  a.attestation, a.rationale, a.trace_json, a.outcome_json,
                  CASE WHEN d.decline_reason = 'timing_only' THEN 'direct' ELSE 'correct' END AS signal,
                  d.decline_reason AS reason_code, d.note, d.channel, 'decline'::TEXT AS source, d.created_at
           FROM al_decisions d
           JOIN al_actions a ON a.org_id = d.org_id AND a.id = d.action_id
           WHERE d.org_id = $1 AND d.verdict = 'decline'
             AND (d.decline_reason IS NOT NULL OR d.note IS NOT NULL)
         ) combined
         ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
        params,
      );

      return res.rows.map((r) => ({
        id: r.id,
        actionId: r.action_id,
        action: r.action,
        target: r.target,
        agentId: r.agent_id,
        agentName: r.agent_name,
        runId: r.run_id,
        attestation: r.attestation,
        rationale: r.rationale,
        trace: r.trace_json,
        outcome: r.outcome_json,
        signal: r.signal,
        reasonCode: r.reason_code,
        note: r.note,
        channel: r.channel,
        source: r.source,
        createdAt: r.created_at.toISOString(),
      }));
    });
  }

  return {
    recordAction,
    updateActionOutcome,
    recordFeedback,
    listFeedback,
    computeAutonomyRollupTx,
    enforceAutoDemotionTx,
  };
}
