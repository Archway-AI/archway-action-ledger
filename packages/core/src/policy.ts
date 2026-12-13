import type { KillSwitchScope, PolicyDocument, PolicyRule, RiskTier } from "./schemas.ts";

export interface ActiveKillSwitch {
  readonly id: string;
  readonly scope: KillSwitchScope;
  readonly target: string | null;
  readonly reason: string;
}

export interface PolicyEvaluationInput {
  readonly action: string;
  readonly risk: RiskTier;
  readonly agentId: string;
  readonly requireApproval?: boolean;
  readonly amountCents?: number;
  readonly dailyAutoSpendCents: number;
  readonly policy: PolicyDocument;
  readonly activeSwitches: readonly ActiveKillSwitch[];
}

export interface PolicyEvaluationResult {
  readonly decision: "auto" | "require_approval" | "deny";
  readonly effectiveRisk: RiskTier;
  readonly reason: string;
  readonly matchedRule?: string;
  readonly blockingSwitchId?: string;
}

const MODE_STRICTNESS: Record<string, number> = {
  auto: 0,
  require_approval: 1,
  deny: 2,
};

function modeStrictness(mode: string): number {
  return MODE_STRICTNESS[mode] ?? 1;
}

const RISK_ORDER: Record<RiskTier, number> = {
  low: 0,
  standard: 1,
  high: 2,
  critical: 3,
};

function maxRisk(a: RiskTier, b: RiskTier | undefined): RiskTier {
  if (!b) return a;
  return RISK_ORDER[b] > RISK_ORDER[a] ? b : a;
}

/** Matches exact action (`gorgias.note.add`), prefix glob (`gorgias.*`), or catch-all (`*`). */
export function matchActionPattern(pattern: string, action: string): number {
  if (pattern === action) return 10_000 + pattern.length;
  if (pattern === "*") return 1;
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1); // keeps trailing '.'
    if (action.startsWith(prefix)) return 100 + prefix.length;
  }
  return -1;
}

export function findBlockingSwitch(
  switches: readonly ActiveKillSwitch[],
  agentId: string,
  action: string,
): ActiveKillSwitch | null {
  for (const sw of switches) {
    if (sw.scope === "org") return sw;
    if (sw.scope === "agent" && sw.target === agentId) return sw;
    if (sw.scope === "action" && sw.target && matchActionPattern(sw.target, action) > 0) {
      return sw;
    }
  }
  return null;
}

/**
 * Pure, fail-closed policy evaluator with non-bypassable code safety floors:
 * 1. Active kill switch always denies immediately.
 * 2. Unmatched actions fail closed to `require_approval` (never silent auto-allow).
 * 3. `critical` risk always requires human approval (or deny).
 * 4. Money-moving actions (`amountCents > 0`) only auto-execute when explicitly capped
 *    with both `maxAmountCents` and `dailyCapCents` and within both limits.
 */
export function evaluatePolicy(input: PolicyEvaluationInput): PolicyEvaluationResult {
  const blocking = findBlockingSwitch(input.activeSwitches, input.agentId, input.action);
  if (blocking) {
    return {
      decision: "deny",
      effectiveRisk: input.risk,
      reason: `kill_switch_active:${blocking.scope}`,
      blockingSwitchId: blocking.id,
    };
  }

  let bestRule: PolicyRule | undefined;
  let bestScore = -1;
  for (const rule of input.policy.rules) {
    const score = matchActionPattern(rule.action, input.action);
    if (
      score > bestScore ||
      (score === bestScore &&
        score > 0 &&
        bestRule !== undefined &&
        modeStrictness(rule.mode) > modeStrictness(bestRule.mode))
    ) {
      bestScore = score;
      bestRule = rule;
    }
  }

  if (!bestRule) {
    return {
      decision: "require_approval",
      effectiveRisk: input.risk,
      reason: "no_matching_policy_rule",
    };
  }

  const effectiveRisk = maxRisk(input.risk, bestRule.minRisk);

  if (bestRule.mode === "deny") {
    return {
      decision: "deny",
      effectiveRisk,
      reason: "policy_rule_denied",
      matchedRule: bestRule.action,
    };
  }

  if (bestRule.mode !== "auto") {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason:
        bestRule.mode === "require_approval" ? "policy_requires_approval" : "invalid_policy_mode",
      matchedRule: bestRule.action,
    };
  }

  // Caller-side tighten-only floor: caller may always escalate an auto rule to require_approval.
  if (input.requireApproval) {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason: "caller_required_approval",
      matchedRule: bestRule.action,
    };
  }

  // Code safety floor: critical actions never auto-execute.
  if (effectiveRisk === "critical") {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason: "critical_risk_floor",
      matchedRule: bestRule.action,
    };
  }

  // Code safety floor: invalid spend inputs fail closed; capped rules require explicit amountCents;
  // money-moving actions require explicit per-action AND daily caps for auto.
  if (!Number.isSafeInteger(input.dailyAutoSpendCents) || input.dailyAutoSpendCents < 0) {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason: "invalid_daily_spend_total",
      matchedRule: bestRule.action,
    };
  }
  const hasMoneyCaps =
    bestRule.maxAmountCents !== undefined || bestRule.dailyCapCents !== undefined;
  if (hasMoneyCaps && input.amountCents === undefined) {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason: "amount_required_for_capped_rule",
      matchedRule: bestRule.action,
    };
  }
  if (
    input.amountCents !== undefined &&
    (!Number.isSafeInteger(input.amountCents) || input.amountCents < 0)
  ) {
    return {
      decision: "require_approval",
      effectiveRisk,
      reason: "invalid_amount_cents",
      matchedRule: bestRule.action,
    };
  }

  const amount = input.amountCents ?? 0;
  if (amount > 0) {
    if (bestRule.maxAmountCents === undefined || bestRule.dailyCapCents === undefined) {
      return {
        decision: "require_approval",
        effectiveRisk,
        reason: "money_requires_explicit_caps",
        matchedRule: bestRule.action,
      };
    }
    if (amount > bestRule.maxAmountCents) {
      return {
        decision: bestRule.hardDenyOverCap ? "deny" : "require_approval",
        effectiveRisk,
        reason: "exceeds_max_amount_cap",
        matchedRule: bestRule.action,
      };
    }
    if (input.dailyAutoSpendCents + amount > bestRule.dailyCapCents) {
      return {
        decision: bestRule.hardDenyOverCap ? "deny" : "require_approval",
        effectiveRisk,
        reason: "exceeds_daily_spend_cap",
        matchedRule: bestRule.action,
      };
    }
  }

  return {
    decision: "auto",
    effectiveRisk,
    reason: "policy_auto_allowed",
    matchedRule: bestRule.action,
  };
}
