import type { ImpactPreviewMetric, ImpactPreviewProps, ImpactTone } from "@archwayai/ui/decision";
import type { CockpitAction } from "./api";

const ALLOWED_TONES = new Set<ImpactTone>(["neutral", "positive", "warning", "danger"]);
const MAX_METRICS = 6;

// Guard against leaking raw PII (emails/phones), long hex hashes, or internal token/trace IDs onto DecisionCard.
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const HEX_HASH_RE = /\b[0-9a-f]{24,}\b/i;
const INTERNAL_ID_RE =
  /\b(?:war_v1\.|al_(?:live|dev)_|rcpt_|act_|org_|agt_|war_|usr_|subj_)[A-Za-z0-9._-]{6,}\b/i;

const POLICY_REASON_LABELS: Record<string, string> = {
  policy_require_approval: "Policy requires human sign-off",
  policy_default_require_approval: "Default fail-closed review",
  caller_required_approval: "Caller requested human review",
  exceeds_max_amount_cap: "Exceeds single-action spend cap",
  exceeds_daily_spend_cap: "Exceeds daily auto-spend cap",
  money_requires_explicit_caps: "Uncapped monetary action",
  amount_required_for_capped_rule: "Missing amount for capped rule",
  high_risk_requires_approval: "High-risk action gate",
  critical_risk_requires_approval: "Critical-risk action gate",
  policy_auto_allowed: "Within autonomous policy",
};

export function humanizePolicyReason(reason: string): string {
  return POLICY_REASON_LABELS[reason] ?? reason.replaceAll("_", " ");
}

export function isSafeCardText(raw: unknown, maxLen: number): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return false;
  if (EMAIL_RE.test(trimmed) || HEX_HASH_RE.test(trimmed) || INTERNAL_ID_RE.test(trimmed)) {
    return false;
  }
  return true;
}

function formatMoney(amountCents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amountCents / 100);
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${currency}`;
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

/**
 * Projects a governed action into deterministic `<ImpactPreview />` props for Cockpit's `<DecisionCard />`.
 *
 * - Prefers wedge-provided `action.input.impactPreview` (which is canonically hashed into `payloadSha256`,
 *   preventing preview-vs-execution bait-and-switch) after strict anti-PII / anti-hash validation.
 * - Falls back cleanly to deterministic action metadata when absent or invalid, staying fail-quiet on 0 exceptions.
 */
export function deriveImpactPreview(action: CockpitAction): ImpactPreviewProps {
  const explicit = parseWedgeImpactPreview(action.input?.["impactPreview"]);
  if (explicit) return explicit;

  const metrics: ImpactPreviewMetric[] = [];
  if (action.amountCents !== null && action.currency) {
    metrics.push({
      label: "Financial impact",
      value: formatMoney(action.amountCents, action.currency),
      tone: action.risk === "critical" ? "danger" : action.risk === "high" ? "warning" : "neutral",
    });
  }
  metrics.push(
    {
      label: "Action",
      value: isSafeCardText(action.action, 64) ? action.action : "Governed action",
      tone: "neutral",
    },
    {
      label: "Risk tier",
      value: action.risk,
      tone: riskTone(action.risk),
    },
    {
      label: "Approval gate",
      value: humanizePolicyReason(action.policyReason),
      tone: "neutral",
    },
  );

  const scopeLabel = isSafeCardText(action.target, 72)
    ? `Target: ${action.target.trim()}`
    : "Governed action impact";

  return {
    scopeLabel,
    metrics,
  };
}
