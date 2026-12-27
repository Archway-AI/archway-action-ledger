import type {
  EvidenceRenderMode,
  EvidenceThumbProps,
  ImpactPreviewMetric,
  ImpactPreviewProps,
  ImpactTone,
} from "@archwayai/ui/decision";
import type { CockpitAction } from "./api";

const ALLOWED_TONES = new Set<ImpactTone>(["neutral", "positive", "warning", "danger"]);
const ALLOWED_EVIDENCE_MODES = new Set<EvidenceRenderMode>([
  "inline",
  "blur_with_details_link",
  "omit_link_only",
]);
const MAX_METRICS = 6;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}|(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4})(?!\d)/;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const HEX_HASH_RE = /(?:^|[^0-9a-f])[0-9a-f]{24,}(?![0-9a-f])/i;
const INTERNAL_ID_RE =
  /\b(?:war_v1\.|al_(?:live|dev)_|(?:org|agt|act|war|rcpt|pol|sw|key|dec|usr|subj)_[A-Za-z0-9._-]{4,})/i;

const POLICY_REASON_LABELS: Record<string, string> = {
  policy_requires_approval: "A rule asks for a person.",
  no_matching_policy_rule: "No matching policy rule",
  policy_rule_denied: "Blocked by policy rule",
  invalid_policy_mode: "Invalid policy mode",
  caller_required_approval: "Review requested by agent",
  critical_risk_floor: "Critical risk requires approval",
  invalid_daily_spend_total: "Daily spend check failed",
  amount_required_for_capped_rule: "Missing amount for spending limit",
  invalid_amount_cents: "Invalid amount",
  money_requires_explicit_caps: "Spending limit required",
  exceeds_max_amount_cap: "Over per-action limit",
  exceeds_daily_spend_cap: "Over daily spending limit",
  policy_auto_allowed: "Allowed by policy",
  unmanaged_action_observed: "Logged by hook",
  "kill_switch_active:org": "Blocked by organization stop",
  "kill_switch_active:agent": "Blocked by agent stop",
  "kill_switch_active:action": "Blocked by action stop",
};

export function isSafeCardText(raw: unknown, maxLen: number): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return false;
  if (
    EMAIL_RE.test(trimmed) ||
    PHONE_RE.test(trimmed) ||
    UUID_RE.test(trimmed) ||
    HEX_HASH_RE.test(trimmed) ||
    INTERNAL_ID_RE.test(trimmed)
  ) {
    return false;
  }
  return true;
}

const reportReasons = new Map([
  ["kill_switch_active:org", "an organization stop was active"],
  ["kill_switch_active:agent", "an agent stop was active"],
  ["kill_switch_active:action", "a stop was active for this action"],
  ["policy_rule_denied", "a rule denied it"],
  ["policy_requires_approval", "a rule required a person's approval"],
  ["exceeds_max_amount_cap", "the amount exceeded the per-action limit"],
  ["exceeds_daily_spend_cap", "the amount exceeded the daily spending limit"],
  ["critical_risk_floor", "critical risk required approval"],
  ["caller_required_approval", "the caller requested approval"],
  ["invalid_daily_spend_total", "the daily spend check failed"],
  ["amount_required_for_capped_rule", "the amount needed to check the spending limit was missing"],
  ["money_requires_explicit_caps", "required spending limits were missing"],
  ["invalid_amount_cents", "the amount was invalid"],
  ["invalid_policy_mode", "the rule was invalid"],
]);
export function humanizePolicyReason(reason: string, violation = false): string {
  if (violation) {
    const why = reportReasons.get(reason) ?? "the action was against policy";
    return `The agent reported this action although ${why}. Action Ledger did not stop it.`;
  }

  if (Object.hasOwn(POLICY_REASON_LABELS, reason)) {
    return POLICY_REASON_LABELS[reason]!;
  }
  if (reason.startsWith("kill_switch_active:")) {
    return "Blocked by active kill switch";
  }
  const fallback = reason.replaceAll("_", " ").trim();
  return isSafeCardText(fallback, 80) ? fallback : "Human approval required";
}

const currencies = new Set(Intl.supportedValuesOf("currency"));
export function amount({ amountCents, currency }: CockpitAction) {
  if (amountCents == null) return null;
  if (!currency) return amountCents + " in the smallest unit, currency not set";
  return (
    formatMoney(amountCents, currency) ??
    amountCents + " " + currency.replace(/[\r\n]/g, " ").slice(0, 32) + " in the smallest unit"
  );
}
export function formatMoney(amountMinorUnits: number, currency: string): string | null {
  if (!Number.isFinite(amountMinorUnits) || !CURRENCY_CODE_RE.test(currency)) {
    return null;
  }
  try {
    const probe = new Intl.NumberFormat("en-US", { style: "currency", currency });
    const digits = currencies.has(currency)
      ? probe.resolvedOptions().maximumFractionDigits
      : undefined;
    return digits === undefined
      ? `${amountMinorUnits} ${currency} in the smallest unit`
      : probe.format(amountMinorUnits / 10 ** digits);
  } catch {
    return `${amountMinorUnits} minor units (${currency})`;
  }
}

function riskTone(risk: CockpitAction["risk"]): ImpactTone {
  if (risk === "critical") return "danger";
  if (risk === "high") return "warning";
  return "neutral";
}

function parseWedgeImpactPreview(raw: unknown): ImpactPreviewProps | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj["metrics"])) return null;

  const seenLabels = new Set<string>();
  const metrics: ImpactPreviewMetric[] = [];
  for (const item of obj["metrics"]) {
    if (metrics.length >= MAX_METRICS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const m = item as Record<string, unknown>;
    if (!isSafeCardText(m["label"], 64) || !isSafeCardText(m["value"], 64)) continue;
    const label = m["label"].trim();
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);

    const toneRaw = m["tone"];
    const tone: ImpactTone | undefined =
      typeof toneRaw === "string" && ALLOWED_TONES.has(toneRaw as ImpactTone)
        ? (toneRaw as ImpactTone)
        : undefined;
    const delta = isSafeCardText(m["delta"], 64) ? m["delta"].trim() : undefined;

    metrics.push({
      label,
      value: m["value"].trim(),
      ...(delta ? { delta } : {}),
      ...(tone ? { tone } : {}),
    });
  }

  if (metrics.length === 0) return null;

  const scopeLabel = isSafeCardText(obj["scopeLabel"], 96) ? obj["scopeLabel"].trim() : undefined;
  const rawExceptions = obj["exceptionsCount"];
  const exceptionsCount =
    typeof rawExceptions === "number" && Number.isSafeInteger(rawExceptions) && rawExceptions > 0
      ? rawExceptions
      : undefined;
  const exceptionsLabel =
    exceptionsCount !== undefined && isSafeCardText(obj["exceptionsLabel"], 96)
      ? obj["exceptionsLabel"].trim()
      : undefined;
  const notice = isSafeCardText(obj["notice"], 180) ? obj["notice"].trim() : undefined;

  return {
    metrics,
    ...(scopeLabel ? { scopeLabel } : {}),
    ...(exceptionsCount !== undefined ? { exceptionsCount } : {}),
    ...(exceptionsLabel ? { exceptionsLabel } : {}),
    ...(notice ? { notice } : {}),
  };
}

export function actionReason(a: CockpitAction) {
  return humanizePolicyReason(a.policyReason, a.status === "recorded" && a.policyViolation);
}
export function deriveImpactPreview(action: CockpitAction): ImpactPreviewProps {
  const explicit = parseWedgeImpactPreview(action.input?.["impactPreview"]);
  if (explicit) return explicit;

  const metrics: ImpactPreviewMetric[] = [];
  const moneyText = amount(action);
  const tone = riskTone(action.risk);
  if (moneyText) metrics.push({ label: "Amount", value: moneyText, tone });
  const name = isSafeCardText(action.action, 64) ? action.action.trim() : "Action";
  const risk = action.risk.charAt(0).toUpperCase() + action.risk.slice(1);
  metrics.push(
    { label: "Action", value: name, tone: "neutral" },
    { label: "Risk", value: risk, tone },
    { label: "Reason", value: actionReason(action), tone: "neutral" },
  );
  const scopeLabel = isSafeCardText(action.target, 72) ? action.target.trim() : "Action summary";

  const safeRationale = isSafeCardText(action.rationale, 180) ? action.rationale.trim() : undefined;

  return {
    scopeLabel,
    metrics,
    ...(safeRationale ? { notice: safeRationale } : {}),
  };
}

export function safeTraceUrl(action: Pick<CockpitAction, "trace">): string | null {
  const raw = action.trace?.url;
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function extractSafeEvidence(
  action: Pick<CockpitAction, "input">,
  detailsHref?: string,
): EvidenceThumbProps | null {
  const raw = action.input?.["evidence"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const modeRaw = obj["mode"];
  const mode: EvidenceRenderMode =
    typeof modeRaw === "string" && ALLOWED_EVIDENCE_MODES.has(modeRaw as EvidenceRenderMode)
      ? (modeRaw as EvidenceRenderMode)
      : "omit_link_only";
  const alt = isSafeCardText(obj["alt"], 120) ? obj["alt"].trim() : "Action evidence preview";
  const badge = isSafeCardText(obj["badge"], 48) ? obj["badge"].trim() : undefined;
  let src: string | undefined;
  if (typeof obj["url"] === "string") {
    try {
      const parsed = new URL(obj["url"]);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        src = parsed.toString();
      }
    } catch {
      src = undefined;
    }
  }
  if (!src && mode !== "omit_link_only") return null;
  return {
    ...(src ? { src } : {}),
    alt,
    mode,
    ...(badge ? { badge } : {}),
    ...(detailsHref ? { detailsHref } : {}),
  };
}

export interface DecisionCardProjection {
  readonly eyebrow: string;
  readonly headline: string;
  readonly trustLine: string;
  readonly impact: ImpactPreviewProps;
}

export function projectDecisionCard(action: CockpitAction): DecisionCardProjection {
  const safeAction = isSafeCardText(action.action, 64) ? action.action.trim() : "Action";
  const safeAgent = isSafeCardText(action.agentName, 64)
    ? action.agentName.trim()
    : isSafeCardText(action.agentId, 64)
      ? action.agentId.trim()
      : "Agent";
  const moneyText = amount(action);
  const amountSuffix = moneyText ? ` · ${moneyText}` : "";
  const safeTarget = isSafeCardText(action.target, 72) ? action.target.trim() : null;
  const headline = isSafeCardText(action.summary, 280)
    ? action.summary.trim()
    : safeTarget
      ? `${safeAction} on ${safeTarget}`
      : `Review ${safeAction}`;

  return {
    eyebrow: `${safeAction} · ${safeAgent}${amountSuffix}`,
    headline,
    trustLine: `${actionReason(action)} · Verified payload`,
    impact: deriveImpactPreview(action),
  };
}
