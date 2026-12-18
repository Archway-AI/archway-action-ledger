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

// Guard against leaking raw PII (emails, phone numbers), raw hex/UUID hashes, or internal token/trace IDs onto DecisionCard.
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}|(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4})(?!\d)/;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const HEX_HASH_RE = /(?:^|[^0-9a-f])[0-9a-f]{24,}(?![0-9a-f])/i;
const INTERNAL_ID_RE =
  /\b(?:war_v1\.|al_(?:live|dev)_|(?:org|agt|act|war|rcpt|pol|sw|key|dec|usr|subj)_[A-Za-z0-9._-]{4,})/i;

const POLICY_REASON_LABELS: Record<string, string> = {
  policy_requires_approval: "Policy requires human sign-off",
  no_matching_policy_rule: "No matching policy rule (fail-closed)",
  policy_rule_denied: "Blocked by policy rule",
  invalid_policy_mode: "Invalid policy mode (fail-closed)",
  caller_required_approval: "Caller requested human review",
  critical_risk_floor: "Critical-risk approval floor",
  invalid_daily_spend_total: "Spend total check (fail-closed)",
  amount_required_for_capped_rule: "Missing amount for capped rule",
  invalid_amount_cents: "Invalid monetary amount (fail-closed)",
  money_requires_explicit_caps: "Uncapped monetary action",
  exceeds_max_amount_cap: "Exceeds single-action spend cap",
  exceeds_daily_spend_cap: "Exceeds daily auto-spend cap",
  policy_auto_allowed: "Within autonomous policy",
  unmanaged_action_observed: "Observed via post-hook",
  "kill_switch_active:org": "Blocked by org kill switch",
  "kill_switch_active:agent": "Blocked by agent kill switch",
  "kill_switch_active:action": "Blocked by action kill switch",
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

export function humanizePolicyReason(reason: string): string {
  if (Object.hasOwn(POLICY_REASON_LABELS, reason)) {
    return POLICY_REASON_LABELS[reason]!;
  }
  if (reason.startsWith("kill_switch_active:")) {
    return "Blocked by active kill switch";
  }
  const fallback = reason.replaceAll("_", " ").trim();
  return isSafeCardText(fallback, 80) ? fallback : "Human approval required";
}

export function formatMoney(amountMinorUnits: number, currency: string): string | null {
  if (!Number.isFinite(amountMinorUnits) || !CURRENCY_CODE_RE.test(currency)) {
    return null;
  }
  try {
    const probe = new Intl.NumberFormat("en-US", { style: "currency", currency });
    const fractionDigits = probe.resolvedOptions().maximumFractionDigits ?? 2;
    const divisor = 10 ** fractionDigits;
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amountMinorUnits / divisor);
  } catch {
    return `${(amountMinorUnits / 100).toFixed(2)} ${currency}`;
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
 *   preventing preview-vs-execution bait-and-switch) after strict anti-PII / anti-hash / anti-ID validation.
 * - Falls back cleanly to deterministic action metadata when absent or invalid, staying fail-quiet on 0 exceptions.
 */
export function deriveImpactPreview(action: CockpitAction): ImpactPreviewProps {
  const explicit = parseWedgeImpactPreview(action.input?.["impactPreview"]);
  if (explicit) return explicit;

  const metrics: ImpactPreviewMetric[] = [];
  const moneyText =
    action.amountCents !== null && action.currency
      ? formatMoney(action.amountCents, action.currency)
      : null;
  if (moneyText) {
    metrics.push({
      label: "Financial impact",
      value: moneyText,
      tone: riskTone(action.risk),
    });
  }
  const safeAction = isSafeCardText(action.action, 64) ? action.action.trim() : "Governed action";
  metrics.push(
    {
      label: "Action",
      value: safeAction,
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

  const safeRationale = isSafeCardText(action.rationale, 180)
    ? `Why: ${action.rationale.trim()}`
    : undefined;

  return {
    scopeLabel,
    metrics,
    ...(safeRationale ? { notice: safeRationale } : {}),
  };
}

/** Validates an external trace link strictly to http(s) URLs. */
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

/**
 * Extracts an optional digest-bound visual preview from `action.input.evidence` with fail-closed
 * render-mode validation and zero-PII alt/badge scrubbing for `<EvidenceThumb />`.
 */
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

/**
 * Projects ALL card-face text (`eyebrow`, `headline`, `trustLine`, and `impact`) through the
 * zero-PII / zero-hash / zero-internal-ID guard so untrusted inputs cannot leak onto `<DecisionCard />`.
 */
export function projectDecisionCard(action: CockpitAction): DecisionCardProjection {
  const safeAction = isSafeCardText(action.action, 64) ? action.action.trim() : "Governed action";
  const safeAgent = isSafeCardText(action.agentName, 64)
    ? action.agentName.trim()
    : isSafeCardText(action.agentId, 64)
      ? action.agentId.trim()
      : "Agent";
  const moneyText =
    action.amountCents !== null && action.currency
      ? formatMoney(action.amountCents, action.currency)
      : null;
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
    trustLine: `Policy: ${humanizePolicyReason(action.policyReason)} · Payload digest verified`,
    impact: deriveImpactPreview(action),
  };
}
