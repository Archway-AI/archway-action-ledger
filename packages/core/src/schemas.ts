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
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];
export const ActionStatusSchema = z.enum(ACTION_STATUSES);

export const DECLINE_REASON_CODES = [
  "missing_business_rule",
  "wrong_judgment",
  "wrong_tone_or_creative",
  "bad_or_stale_data",
  "timing_only",
] as const;
export type DeclineReasonCode = (typeof DECLINE_REASON_CODES)[number];
export const DeclineReasonCodeSchema = z.enum(DECLINE_REASON_CODES);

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
    /** Optional delegation/run context carried into receipts for cross-system tracing. */
    agentName: z.string().min(1).max(120).optional(),
    runId: z.string().min(1).max(128).optional(),
    /** Approval / warrant TTL in seconds (default 900s = 15m, max 7d). */
    expiresInSeconds: z.number().int().min(30).max(604_800).optional(),
  })
  .refine(
    (v) => (v.amountCents === undefined) === (v.currency === undefined),
    "amountCents and currency must be provided together",
  );

export type ProposeActionInput = z.infer<typeof ProposeActionInputSchema>;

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
