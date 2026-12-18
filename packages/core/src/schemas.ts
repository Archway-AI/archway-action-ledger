import { z } from "zod";
import { DIGEST_RE } from "./canonical.ts";

export const RISK_TIERS = ["low", "standard", "high", "critical"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];
export const RiskTierSchema = z.enum(RISK_TIERS);

export const ACTION_STATUSES = [
  "approved",
  "pending_approval",
  "denied",
  "executing",
  "succeeded",
  "failed",
  "outcome_unknown",
  "reconciled",
  "expired",
  "recorded",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];
export const ActionStatusSchema = z.enum(ACTION_STATUSES);

export const ATTESTATION_MODES = ["warrant_governed", "policy_auto", "agent_reported"] as const;
export type AttestationMode = (typeof ATTESTATION_MODES)[number];
export const AttestationModeSchema = z.enum(ATTESTATION_MODES);

export const OUTCOME_STATUSES = [
  "succeeded",
  "failed",
  "unknown",
  "positive",
  "neutral",
  "negative",
  "reverted",
] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];
export const OutcomeStatusSchema = z.enum(OUTCOME_STATUSES);

export const DECLINE_REASON_CODES = [
  "missing_business_rule",
  "wrong_judgment",
  "wrong_tone_or_creative",
  "bad_or_stale_data",
  "timing_only",
] as const;
export type DeclineReasonCode = (typeof DECLINE_REASON_CODES)[number];
export const DeclineReasonCodeSchema = z.enum(DECLINE_REASON_CODES);

export const FEEDBACK_SIGNALS = ["reinforce", "direct", "correct"] as const;
export type FeedbackSignal = (typeof FEEDBACK_SIGNALS)[number];
export const FeedbackSignalSchema = z.enum(FEEDBACK_SIGNALS);

export const FEEDBACK_REASON_CODES = [
  ...DECLINE_REASON_CODES,
  "great_judgment",
  "outcome_confirmed",
  "policy_violation",
] as const;
export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];
export const FeedbackReasonCodeSchema = z.enum(FEEDBACK_REASON_CODES);

export const AUTONOMY_RUNGS = [
  "shadow",
  "human_approved",
  "policy_autonomous_capped",
  "auto_demoted",
] as const;
export type AutonomyRung = (typeof AUTONOMY_RUNGS)[number];
export const AutonomyRungSchema = z.enum(AUTONOMY_RUNGS);

export const KILL_SWITCH_SCOPES = ["org", "agent", "action"] as const;
export type KillSwitchScope = (typeof KILL_SWITCH_SCOPES)[number];
export const KillSwitchScopeSchema = z.enum(KILL_SWITCH_SCOPES);

export const ACTION_NAME_RE = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)+$/;
export const CURRENCY_RE = /^[A-Z]{3}$/;

export const TraceRefSchema = z.object({
  provider: z.string().min(1).max(64).optional(),
  traceId: z.string().min(1).max(256).optional(),
  spanId: z.string().min(1).max(256).optional(),
  url: z
    .string()
    .url()
    .max(1024)
    .refine((u) => /^https?:\/\//i.test(u), "trace url must use http or https")
    .optional(),
});
export type TraceRef = z.infer<typeof TraceRefSchema>;

export const ActionOutcomeSchema = z.object({
  status: OutcomeStatusSchema,
  summary: z.string().max(500).optional(),
  providerRef: z.string().max(256).optional(),
  errorCode: z.string().max(128).optional(),
  metrics: z
    .record(z.string(), z.union([z.string().max(128), z.number().finite(), z.boolean()]))
    .optional(),
});
export type ActionOutcome = z.infer<typeof ActionOutcomeSchema>;

export const ProposeActionInputSchema = z
  .object({
    /** Dot-namespaced action identifier, e.g. `gorgias.note.add` or `shopify.refund.create`. */
    action: z
      .string()
      .regex(ACTION_NAME_RE, "action must be dot-namespaced lowercase, e.g. cx.note.add"),
    /** Domain target identifier, e.g. `ticket:48291` or `order:9912`. */
    target: z.string().min(1).max(256),
    /** Arbitrary JSON action payload (hashed canonically into `payloadSha256`). */
    input: z.record(z.string(), z.unknown()),
    /** Optional customer/subject identifier; hashed into PII-free `subjectRef` in receipts. */
    subject: z.string().min(1).max(256).optional(),
    /** Risk tier requested by caller (policy can only tighten, never loosen). */
    risk: RiskTierSchema.default("standard"),
    /** Optional caller-side tighten-only floor forcing human approval even if policy is `auto` (never loosens `deny`). */
    requireApproval: z.boolean().optional(),
    /** Optional monetary impact in minor units (e.g. cents). Must be paired with `currency`. */
    amountCents: z.number().int().nonnegative().max(100_000_000_00).optional(),
    currency: z.string().regex(CURRENCY_RE).optional(),
    /** Short human-readable summary shown on Slack and Cockpit Decision Cards. */
    summary: z.string().min(1).max(280).optional(),
    /** Concise explanation of why the agent proposed this action (shown on Decision Card & Review). */
    rationale: z.string().min(1).max(2000).optional(),
    /** Optional delegation/run context carried into receipts for cross-system tracing. */
    agentName: z.string().min(1).max(120).optional(),
    runId: z.string().min(1).max(128).optional(),
    /** Optional pointer to an external execution trace (Eve, OTel, Langfuse, CLI transcript). */
    trace: TraceRefSchema.optional(),
    /** Approval / warrant TTL in seconds (default 900s = 15m, max 7d). */
    expiresInSeconds: z.number().int().min(30).max(604_800).optional(),
  })
  .refine(
    (v) => (v.amountCents === undefined) === (v.currency === undefined),
    "amountCents and currency must be provided together",
  );

export type ProposeActionInput = z.infer<typeof ProposeActionInputSchema>;

export const RecordActionInputSchema = z
  .object({
    /** Dot-namespaced action identifier, e.g. `claude.bash.exec` or `gorgias.reply.send`. */
    action: z
      .string()
      .regex(ACTION_NAME_RE, "action must be dot-namespaced lowercase, e.g. cx.note.add"),
    /** Domain target identifier, e.g. `ticket:48291` or `repo:app`. */
    target: z.string().min(1).max(256),
    /** Arbitrary JSON action payload (hashed canonically into `payloadSha256`). */
    input: z.record(z.string(), z.unknown()),
    /** Optional customer/subject identifier; hashed into PII-free `subjectRef` in receipts. */
    subject: z.string().min(1).max(256).optional(),
    risk: RiskTierSchema.default("standard"),
    amountCents: z.number().int().nonnegative().max(100_000_000_00).optional(),
    currency: z.string().regex(CURRENCY_RE).optional(),
    summary: z.string().min(1).max(280).optional(),
    rationale: z.string().min(1).max(2000).optional(),
    agentName: z.string().min(1).max(120).optional(),
    runId: z.string().min(1).max(128).optional(),
    trace: TraceRefSchema.optional(),
    outcome: ActionOutcomeSchema.optional(),
  })
  .refine(
    (v) => (v.amountCents === undefined) === (v.currency === undefined),
    "amountCents and currency must be provided together",
  );
export type RecordActionInput = z.infer<typeof RecordActionInputSchema>;

export const UpdateOutcomeInputSchema = ActionOutcomeSchema.extend({
  trace: TraceRefSchema.optional(),
});
export type UpdateOutcomeInput = z.infer<typeof UpdateOutcomeInputSchema>;

export const RecordFeedbackInputSchema = z.object({
  signal: FeedbackSignalSchema,
  /** Strictly optional — low-friction 1-click feedback must never force a form. */
  reasonCode: FeedbackReasonCodeSchema.optional(),
  note: z.string().min(1).max(1000).optional(),
});
export type RecordFeedbackInput = z.infer<typeof RecordFeedbackInputSchema>;

export const DecideActionInputSchema = z.object({
  verdict: z.enum(["approve", "decline"]),
  /** Exact canonical SHA-256 of the action payload being decided (prevents bait-and-switch). */
  payloadSha256: z.string().regex(DIGEST_RE),
  declineReason: DeclineReasonCodeSchema.optional(),
  note: z.string().max(1000).optional(),
});
export type DecideActionInput = z.infer<typeof DecideActionInputSchema>;

export const CompleteActionInputSchema = z.object({
  warrant: z.string().min(16),
  outcome: z.enum(["succeeded", "failed", "unknown"]),
  providerRef: z.string().max(256).optional(),
  errorCode: z.string().max(128).optional(),
  summary: z.string().max(500).optional(),
});
export type CompleteActionInput = z.infer<typeof CompleteActionInputSchema>;

export const ReconcileActionInputSchema = z.object({
  resolution: z.enum(["confirmed_succeeded", "confirmed_failed", "compensated"]),
  providerRef: z.string().max(256).optional(),
  note: z.string().min(1).max(1000),
});
export type ReconcileActionInput = z.infer<typeof ReconcileActionInputSchema>;

export const KillSwitchInputSchema = z
  .object({
    scope: KillSwitchScopeSchema,
    /** Required when scope is `agent` or `action`; omitted when scope is `org`. */
    target: z.string().min(1).max(256).optional(),
    reason: z.string().min(1).max(500),
  })
  .refine(
    (v) => (v.scope === "org" ? v.target === undefined : v.target !== undefined),
    "target is required for agent/action scopes and forbidden for org scope",
  );
export type KillSwitchInput = z.infer<typeof KillSwitchInputSchema>;

export const PolicyRuleSchema = z.object({
  /** Action pattern: exact (`gorgias.note.add`), prefix wildcard (`gorgias.*`), or `*`. */
  action: z.string().min(1).max(128),
  mode: z.enum(["auto", "require_approval", "deny"]),
  /** Optional minimum risk tier override (policy may tighten risk, never lower it). */
  minRisk: RiskTierSchema.optional(),
  /** For `auto` mode on money-moving actions: max single-action cents allowed without approval. */
  maxAmountCents: z.number().int().nonnegative().optional(),
  /** For `auto` mode on money-moving actions: max org daily auto spend cents before approval. */
  dailyCapCents: z.number().int().nonnegative().optional(),
  /** If true, exceeding caps hard-denies instead of routing to human approval. */
  hardDenyOverCap: z.boolean().optional(),
  /** Optional label for Cockpit / Executive Brief display. */
  description: z.string().max(240).optional(),
});
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

export const PolicyRulesArraySchema = z
  .array(PolicyRuleSchema)
  .max(200)
  .refine((rules) => new Set(rules.map((r) => r.action)).size === rules.length, {
    message: "duplicate policy rule action patterns are not allowed",
  });

export const PolicyDocumentSchema = z.object({
  version: z.number().int().positive(),
  rules: PolicyRulesArraySchema,
});
export type PolicyDocument = z.infer<typeof PolicyDocumentSchema>;

export const RefusalEnvelopeSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  next_action: z.string(),
  approval_url: z.string().url().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type RefusalEnvelope = z.infer<typeof RefusalEnvelopeSchema>;

export interface AutonomyEvaluationInput {
  readonly currentRung: AutonomyRung;
  readonly cleanApprovals: number;
  readonly edits: number;
  /** Excludes `timing_only` declines, which never penalize a rule. */
  readonly penalizedDeclines: number;
  readonly rollbacks: number;
  readonly minCleanForGraduation?: number;
}

export interface AutonomyTransitionVerdict {
  readonly nextRung: AutonomyRung;
  readonly requiresHumanSignoff: boolean;
  readonly reason:
    "rollback_detected" | "drift_threshold_exceeded" | "eligible_for_graduation" | "stay";
}

export function evaluateAutonomyTransition(
  input: AutonomyEvaluationInput,
): AutonomyTransitionVerdict {
  const minClean = input.minCleanForGraduation ?? 10;
  const total = input.cleanApprovals + input.edits + input.penalizedDeclines;

  if (input.currentRung === "policy_autonomous_capped") {
    if (input.rollbacks > 0) {
      return {
        nextRung: "auto_demoted",
        requiresHumanSignoff: false,
        reason: "rollback_detected",
      };
    }
    if (total >= 5 && (input.edits + input.penalizedDeclines) / total > 0.15) {
      return {
        nextRung: "auto_demoted",
        requiresHumanSignoff: false,
        reason: "drift_threshold_exceeded",
      };
    }
    return { nextRung: "policy_autonomous_capped", requiresHumanSignoff: false, reason: "stay" };
  }

  if (
    input.currentRung === "human_approved" &&
    input.cleanApprovals >= minClean &&
    input.edits === 0 &&
    input.penalizedDeclines === 0 &&
    input.rollbacks === 0
  ) {
    return {
      nextRung: "policy_autonomous_capped",
      requiresHumanSignoff: true,
      reason: "eligible_for_graduation",
    };
  }

  return { nextRung: input.currentRung, requiresHumanSignoff: false, reason: "stay" };
}

export interface FeedbackEntry {
  readonly id: string;
  readonly actionId: string;
  readonly action: string;
  readonly target: string;
  readonly agentId: string;
  readonly agentName: string | null;
  readonly runId: string | null;
  readonly attestation: AttestationMode;
  readonly rationale: string | null;
  readonly trace: TraceRef | null;
  readonly outcome: ActionOutcome | null;
  readonly signal: FeedbackSignal;
  readonly reasonCode: FeedbackReasonCode | null;
  readonly note: string | null;
  readonly channel: "cockpit" | "slack";
  readonly source: "feedback" | "decline";
  readonly createdAt: string;
}

function oneLine(raw: string, maxLen = 240): string {
  return raw.replaceAll(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Formats recent human feedback into concise passive Markdown context for agent `SessionStart`
 * hooks or MCP reads. Keep `items` short (K = 1..5) to preserve signal over noise.
 */
export function formatFeedbackAsMarkdown(
  items: readonly Pick<
    FeedbackEntry,
    "action" | "signal" | "reasonCode" | "note" | "rationale" | "createdAt"
  >[],
  opts: { readonly heading?: string } = {},
): string {
  const heading = opts.heading ?? "Recent human direction & feedback (Action Ledger)";
  if (items.length === 0) {
    return `# ${heading}\n\nNo recent human feedback recorded yet.\n`;
  }
  const sections: readonly { readonly signal: FeedbackSignal; readonly title: string }[] = [
    { signal: "correct", title: "Corrections (avoid repeating)" },
    { signal: "direct", title: "Directions (adjustments)" },
    { signal: "reinforce", title: "Reinforced (keep doing)" },
  ];
  const lines: string[] = [`# ${heading}`, ""];
  for (const sec of sections) {
    const group = items.filter((item) => item.signal === sec.signal);
    if (group.length === 0) continue;
    lines.push(`## ${sec.title}`);
    for (const item of group) {
      const tag = item.reasonCode ? ` [${item.reasonCode}]` : "";
      const detail = item.note
        ? oneLine(item.note)
        : item.rationale
          ? `Context: ${oneLine(item.rationale, 160)}`
          : "Human feedback recorded";
      lines.push(`- \`${item.action}\`${tag}: ${detail}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export interface AgentAutonomyStatsInput {
  readonly agentId: string;
  readonly agentName: string | null;
  readonly action: string;
  readonly currentRung: AutonomyRung;
  readonly totalActions: number;
  readonly cleanApprovals: number;
  readonly reinforcements: number;
  readonly directions: number;
  /** Corrections & declines excluding `timing_only`. */
  readonly penalizedCorrections: number;
  readonly rollbacks: number;
  readonly minCleanForGraduation?: number;
}

export interface AgentAutonomySummary {
  readonly agentId: string;
  readonly agentName: string | null;
  readonly action: string;
  readonly totalActions: number;
  readonly reviewedCount: number;
  readonly cleanRatePct: number | null;
  readonly currentRung: AutonomyRung;
  readonly verdict: AutonomyTransitionVerdict;
}

/**
 * Per-(agent, action) autonomy rollup (never per human reviewer). Tracks action volume alongside
 * clean-signal rate so coverage stays visible and optimizing acceptance never hides low proposal rate.
 */
export function summarizeAgentAutonomy(input: AgentAutonomyStatsInput): AgentAutonomySummary {
  const cleanSignals = input.cleanApprovals + input.reinforcements;
  const reviewedCount = cleanSignals + input.directions + input.penalizedCorrections;
  const cleanRatePct = reviewedCount > 0 ? Math.round((cleanSignals / reviewedCount) * 100) : null;
  const verdict = evaluateAutonomyTransition({
    currentRung: input.currentRung,
    cleanApprovals: cleanSignals,
    edits: input.directions,
    penalizedDeclines: input.penalizedCorrections,
    rollbacks: input.rollbacks,
    ...(input.minCleanForGraduation !== undefined
      ? { minCleanForGraduation: input.minCleanForGraduation }
      : {}),
  });
  return {
    agentId: input.agentId,
    agentName: input.agentName,
    action: input.action,
    totalActions: input.totalActions,
    reviewedCount,
    cleanRatePct,
    currentRung: input.currentRung,
    verdict,
  };
}
