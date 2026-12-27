import type {
  CockpitAction,
  CockpitReceipt,
  CockpitAttestation,
  CockpitFeedbackEntry,
  CockpitFeedbackSignal,
} from "./api";
import { humanizePolicyReason } from "./impact-preview";

export const ruleModes = {
  auto: "Allow within limits",
  deny: "Not allowed",
  require_approval: "Ask a person",
};

export type BadgeTone = "ok" | "neutral" | "warn" | "err";

const STATUS_LABELS: Record<string, string> = {
  pending_approval: "Needs approval",
  outcome_unknown: "Outcome unknown",
  recorded: "Logged",
  succeeded: "Succeeded",
  failed: "Failed",
  denied: "Blocked",
  declined: "Declined",
  expired: "Expired",
  reconciled: "Resolved",
  approved: "Approved",
  executing: "Running",
  unknown: "Unknown",
  positive: "Succeeded",
  negative: "Failed",
  reverted: "Reversed",
};

const RISK_LABELS: Record<CockpitAction["risk"], string> = {
  low: "Low",
  standard: "Standard",
  high: "High",
  critical: "Critical",
};

const REASON_LABELS: Record<string, string> = {
  great_judgment: "Good judgment",
  outcome_confirmed: "Outcome confirmed",
  missing_business_rule: "A rule is missing",
  wrong_judgment: "Wrong choice",
  wrong_tone_or_creative: "Wrong tone",
  bad_or_stale_data: "Out of date data",
  timing_only: "Not now",
  policy_violation: "Policy alert",
};

const RECEIPT_VERBS: Record<string, { readonly label: string; readonly tone: BadgeTone }> = {
  "action.proposed": { label: "Proposed", tone: "neutral" },
  "action.recorded": { label: "Logged", tone: "neutral" },
  "action.approved": { label: "Approved", tone: "ok" },
  "action.declined": { label: "Declined", tone: "warn" },
  "action.denied": { label: "Blocked", tone: "err" },
  "action.warrant_issued": { label: "Authorized", tone: "ok" },
  "action.succeeded": { label: "Completed", tone: "ok" },
  "action.failed": { label: "Failed", tone: "err" },
  "action.outcome_unknown": { label: "Outcome unknown", tone: "warn" },
  "action.outcome_updated": { label: "Outcome updated", tone: "neutral" },
  "action.reconciled": { label: "Resolved", tone: "ok" },
  "action.expired": { label: "Expired", tone: "neutral" },
  "feedback.recorded": { label: "Feedback added", tone: "neutral" },
  "kill_switch.engaged": { label: "Agents paused", tone: "err" },
  "kill_switch.released": { label: "Agents resumed", tone: "ok" },
  "policy.updated": { label: "Policy updated", tone: "neutral" },
  "api_key.created": { label: "Key created", tone: "neutral" },
  "api_key.revoked": { label: "Key revoked", tone: "warn" },
};

const DECISION_LABELS: Record<string, string> = {
  auto: "Auto-allowed",
  require_approval: "Approval required",
  deny: "Blocked",
};

const RESOLUTION_LABELS: Record<string, string> = {
  confirmed_succeeded: "Confirmed ran",
  confirmed_failed: "Did not run",
  compensated: "Reversed",
};

function sentenceCase(raw: string): string {
  const cleaned = raw.replaceAll("_", " ").replaceAll(".", " ").trim();
  if (!cleaned) return "";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

const PROVIDERS = new Set([
  "claude",
  "cli",
  "commerce",
  "gorgias",
  "klaviyo",
  "shopify",
  "stripe",
  "zendesk",
]);

/** "refund" for both "refund" and "shopify.refund.create". Only a known provider is left out, never another word. */
export function actionObject(action: string): string {
  const parts = action.split(".").filter(Boolean);
  const named = parts.length > 1 && PROVIDERS.has(parts[0]!) ? parts.slice(1) : parts;
  if (named.length > 1 && named.at(-1) === "create") named.pop();
  return sentenceCase(named.join(" ")).toLowerCase() || "request";
}

export function humanizeStatus(status: string): string {
  if (Object.hasOwn(STATUS_LABELS, status)) return STATUS_LABELS[status]!;
  return sentenceCase(status) || "Unknown";
}

export { actionReason as alertDescription } from "./impact-preview";
export const violationLabel = "Reported against a rule";
export function reported(a: CockpitAction) {
  return a.status === "recorded" && a.policyViolation;
}
export function agentResult(status: unknown) {
  if (typeof status !== "string" || !status) return "";
  const result = humanizeStatus(status).toLowerCase();
  return result === "succeeded" || result === "failed"
    ? "Agent says it " + result
    : "Agent reports " + result;
}
export function actionStatus(a: CockpitAction) {
  if (a.status === "denied") {
    if (a.policyReason === "policy_rule_denied" || a.policyReason.startsWith("kill_switch_active:"))
      return "denied";
    // Cap violations may be either a hard block or an escalation declined by a person.
    if (a.policyReason === "exceeds_max_amount_cap" || a.policyReason === "exceeds_daily_spend_cap")
      return "not_allowed";
    return "declined";
  }
  return a.status;
}
export function statusBadgeTone(status: string): BadgeTone | "idle" {
  if (["succeeded", "approved", "reconciled", "positive"].includes(status)) return "ok";
  if (["not_allowed", "failed", "denied", "negative"].includes(status)) return "err";
  if (["outcome_unknown", "pending_approval", "declined"].includes(status)) return "warn";
  return "idle";
}

export function humanizeRisk(risk: CockpitAction["risk"]): string {
  return RISK_LABELS[risk];
}

export function humanizeAttestation(attestation: CockpitAttestation | undefined): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  if (attestation === "warrant_governed") return { label: "Gated", tone: "ok" };
  if (attestation === "policy_auto") return { label: "Auto-allowed", tone: "neutral" };
  return { label: "Observed", tone: "warn" };
}

export function humanizeFeedbackSignal(signal: CockpitFeedbackSignal): string {
  if (signal === "reinforce") return "Good call";
  if (signal === "correct") return "Needs change";
  return "Guidance";
}

export function humanizeReasonCode(code: string): string {
  if (Object.hasOwn(REASON_LABELS, code)) return REASON_LABELS[code]!;
  return sentenceCase(code);
}

export function reportedReceipt(r: CockpitReceipt) {
  return r.verb === "action.recorded" && r.body["policyViolation"] === true;
}
export function humanizeReceiptVerb(verb: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  if (Object.hasOwn(RECEIPT_VERBS, verb)) return RECEIPT_VERBS[verb]!;
  return { label: sentenceCase(verb) || verb, tone: "neutral" };
}

export function humanizeActor(actorType: string, actorId: string): string {
  if (actorType === "system") return actorId === "system" ? "System" : `System · ${actorId}`;
  if (actorType === "human" || actorType === "user") {
    return actorId.startsWith("usr_") ? `User ${actorId}` : actorId;
  }
  const prefix = actorType === "agent" ? "Agent" : sentenceCase(actorType);
  return prefix ? `${prefix} ${actorId}` : actorId;
}

export function humanizeScope(scope: string): string {
  if (scope === "org") return "Organization";
  if (scope === "agent") return "Agent";
  if (scope === "action") return "Action";
  return sentenceCase(scope);
}

export function humanizeReceiptDetails(verb: string, body: Record<string, unknown>): string[] {
  const details: string[] = [];
  const decision = body["decision"];
  if (typeof decision === "string" && decision.length > 0) {
    details.push(DECISION_LABELS[decision] ?? sentenceCase(decision));
  }
  const policyReason = body["policyReason"];
  if (
    typeof policyReason === "string" &&
    policyReason.length > 0 &&
    !(verb === "action.recorded" && policyReason === "unmanaged_action_observed")
  ) {
    const label = humanizePolicyReason(
      policyReason,
      verb === "action.recorded" && body["policyViolation"] === true,
    );
    if (decision === "require_approval" && policyReason === "policy_requires_approval")
      details.pop();
    if (!details.includes(label)) details.push(label);
  }
  const declineReason = body["declineReason"];
  if (typeof declineReason === "string" && declineReason.length > 0) {
    details.push(humanizeReasonCode(declineReason));
  }
  const resolution = body["resolution"];
  if (typeof resolution === "string" && resolution.length > 0) {
    details.push(RESOLUTION_LABELS[resolution] ?? sentenceCase(resolution));
  }
  const providerRef = body["providerRef"];
  if (typeof providerRef === "string" && providerRef.trim().length > 0) {
    details.push(`Ref ${providerRef.trim()}`);
  }
  const scope = body["scope"];
  if (typeof scope === "string" && scope.length > 0) {
    details.push(`${humanizeScope(scope)} scope`);
  }
  const policyVersion = body["policyVersion"];
  if (policyVersion !== undefined && policyVersion !== null && String(policyVersion).length > 0) {
    details.push(`Policy v${String(policyVersion)}`);
  }
  const reason = body["reason"];
  if (typeof reason === "string" && reason.trim().length > 0) {
    details.push(reason.trim());
  }
  return details;
}

export interface GroupedFeedbackChip {
  readonly key: string;
  readonly signal: CockpitFeedbackSignal;
  readonly label: string;
  readonly count: number;
}

export function summarizeFeedback(items: readonly CockpitFeedbackEntry[]): GroupedFeedbackChip[] {
  const grouped = new Map<string, GroupedFeedbackChip>();
  for (const fb of items) {
    const reasonText = fb.reasonCode ? humanizeReasonCode(fb.reasonCode) : "";
    const noteText = fb.note?.trim() ? fb.note.trim().slice(0, 60) : "";
    const parts = [humanizeFeedbackSignal(fb.signal)];
    if (reasonText) parts.push(reasonText);
    if (noteText) parts.push(noteText);
    const label = parts.join(" · ");
    const key = `${fb.signal}|${fb.reasonCode ?? ""}|${noteText}`;
    const existing = grouped.get(key);
    if (existing) {
      grouped.set(key, { ...existing, count: existing.count + 1 });
    } else {
      grouped.set(key, { key, signal: fb.signal, label, count: 1 });
    }
  }
  return Array.from(grouped.values());
}

export function formatSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

const reasons: Record<string, string> = {
  body_digest_mismatch: "The contents do not match the recorded digest.",

  seq_gap: "The receipt sequence has a gap.",
  org_mismatch: "The organization does not match.",
  canonicalization_error: "The receipt could not be read in standard form.",
};
export function receiptProblem(e: { seq: number; reason: string }) {
  const reason = e.reason.split(":")[0]!;
  const message =
    reason === "prev_hash_mismatch"
      ? "does not match the one before it."
      : reason === "hash_mismatch" || reason === "envelope_hash_mismatch"
        ? "does not match its recorded hash."
        : "failed verification.";
  return {
    seq: e.seq,
    title: `Receipt ${e.seq} ${message}`,
    detail:
      reason === "prev_hash_mismatch" ||
      reason === "hash_mismatch" ||
      reason === "envelope_hash_mismatch"
        ? ""
        : (reasons[reason] ?? e.reason.replaceAll("_", " ")),
  };
}

// Keep the original chain in verification order.
export function newestFirst(receipts: Iterable<CockpitReceipt>) {
  const copy = [...receipts];
  copy.reverse();
  return copy;
}
