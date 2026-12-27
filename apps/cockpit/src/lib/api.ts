import type { DeclineReasonCode } from "@archwayai/ui/decision";

function resolveActionLedgerUrl(): string {
  // Dot notation is required so Next.js statically inlines NEXT_PUBLIC_* into client bundles.
  const raw = process.env.NEXT_PUBLIC_ACTION_LEDGER_URL;
  if (raw === undefined) {
    if (
      typeof window !== "undefined" &&
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1"
    ) {
      return "";
    }
    return "http://localhost:4100";
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "same-origin") return "";
  return trimmed.replace(/\/+$/, "");
}

export const ACTION_LEDGER_URL = resolveActionLedgerUrl();

export interface MeResponse {
  user: { userId: string; email: string; name: string };
  orgs: Array<{ id: string; slug: string; name: string; role: string }>;
}

export type CockpitAttestation = "warrant_governed" | "policy_auto" | "agent_reported";
export type CockpitFeedbackSignal = "reinforce" | "direct" | "correct";
export type CockpitFeedbackReasonCode =
  DeclineReasonCode | "great_judgment" | "outcome_confirmed" | "policy_violation";

export interface CockpitTraceRef {
  provider?: string;
  traceId?: string;
  spanId?: string;
  url?: string;
}

export interface CockpitOutcome {
  status: string;
  summary?: string;
  providerRef?: string;
  errorCode?: string;
  metrics?: Record<string, string | number | boolean>;
  updatedAt?: string;
}

export interface CockpitAction {
  id: string;
  orgId: string;
  action: string;
  target: string;
  input: Record<string, unknown>;
  payloadSha256: string;
  subjectRef: string | null;
  risk: "low" | "standard" | "high" | "critical";
  amountCents: number | null;
  currency: string | null;
  summary: string | null;
  rationale?: string | null;
  attestation?: CockpitAttestation;
  trace?: CockpitTraceRef | null;
  outcome?: CockpitOutcome | null;
  policyViolation?: boolean;
  agentId: string;
  agentName: string | null;
  status: string;
  policyReason: string;
  expiresAt: string;
  createdAt: string;
  approvalUrl: string;
}

export interface CockpitFeedbackEntry {
  id: string;
  actionId: string;
  action: string;
  target: string;
  agentId: string;
  agentName: string | null;
  runId: string | null;
  attestation: CockpitAttestation;
  rationale: string | null;
  trace: CockpitTraceRef | null;
  outcome: CockpitOutcome | null;
  signal: CockpitFeedbackSignal;
  reasonCode: CockpitFeedbackReasonCode | null;
  note: string | null;
  channel: "cockpit" | "slack";
  source: "feedback" | "decline";
  createdAt: string;
}

export interface AutonomyRollupRow {
  agentId: string;
  agentName: string | null;
  action: string;
  totalActions: number;
  reviewedCount: number;
  cleanRatePct: number | null;
  currentRung: "shadow" | "human_approved" | "policy_autonomous_capped" | "auto_demoted";
  verdict: {
    nextRung: "shadow" | "human_approved" | "policy_autonomous_capped" | "auto_demoted";
    requiresHumanSignoff: boolean;
    reason: "rollback_detected" | "drift_threshold_exceeded" | "eligible_for_graduation" | "stay";
  };
}

export interface CockpitReceipt {
  id: string;
  orgId: string;
  seq: number;
  verb: string;
  actionId: string | null;
  actorType: string;
  actorId: string;
  payloadSha256: string | null;
  subjectRef: string | null;
  bodyDigest: string;
  body: Record<string, unknown>;
  createdAt: string;
  prevHash: string;
  hash: string;
}

export interface ControlsResponse {
  policy: {
    version: number;
    rules: Array<{
      action: string;
      mode: "auto" | "require_approval" | "deny";
      maxAmountCents?: number;
      minRisk?: CockpitAction["risk"];
      hardDenyOverCap?: boolean;
      dailyCapCents?: number;
      description?: string;
    }>;
  };
  activeSwitches: Array<{
    id: string;
    scope: "org" | "agent" | "action";
    target: string | null;
    reason: string;
  }>;
  apiKeys: Array<{
    id: string;
    name: string;
    agentId: string;
    prefix: string;
    revokedAt: string | null;
    createdAt: string;
  }>;
}

export interface BriefResponse {
  counts: Record<string, number>;
  policyViolations?: number;
  feedbackCounts?: Record<string, number>;
  autonomyRollup?: AutonomyRollupRow[];
  notableDecisions: Array<{
    id: string;
    actionId: string;
    verdict: string;
    channel: string;
    declineReason: string | null;
    action: string;
    target: string;
    actorLabel: string;
    createdAt: string;
  }>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly currentStatus?: string;
  constructor(status: number, code: string, message: string, currentStatus?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.currentStatus = currentStatus;
  }
}
class ConnectionError extends Error {}

export function failure(e: unknown, task: string) {
  if (e instanceof ApiError && e.status === 404)
    return "Could not " + task + ". Check the address and organization, then retry.";
  if (e instanceof ApiError && e.status === 403)
    return (
      "You do not have access to " + task + ". Check your organization or ask an administrator."
    );
  if (e instanceof ApiError && e.message && !/^HTTP |^Error:/.test(e.message)) return e.message;
  if (e instanceof ConnectionError)
    return "Could not " + task + ". Check your connection and try again.";
  return "Action Ledger could not answer.";
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers["content-type"] = "application/json";
  if (init?.headers) Object.assign(headers, init.headers);
  const res = await fetch(`${ACTION_LEDGER_URL}${path}`, {
    ...init,
    credentials: "include",
    headers,
  }).catch(() => {
    throw new ConnectionError();
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body?.code ?? "", body?.message ?? "", body?.details?.status);
  }
  return res.json() as Promise<T>;
}

export const cockpitApi = {
  me: () => apiFetch<MeResponse>("/v1/me"),
  signIn: (email: string, password: string) =>
    apiFetch<{ user: { id: string } }>("/api/auth/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  signInWithGoogle: (callbackURL = "/requests", errorCallbackURL = "/sign-in") =>
    apiFetch<{ url?: string; redirect: boolean }>("/api/auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider: "google", callbackURL, errorCallbackURL }),
    }),
  signOut: () =>
    apiFetch<{ success?: boolean }>("/api/auth/sign-out", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  listActions: (
    orgId: string,
    opts?: {
      status?: string;
      attestation?: CockpitAttestation;
      policyViolation?: boolean;
      limit?: number;
    },
  ) => {
    const params = new URLSearchParams();
    if (opts?.status) params.set("status", opts.status);
    if (opts?.attestation) params.set("attestation", opts.attestation);
    if (opts?.policyViolation !== undefined) {
      params.set("policyViolation", String(opts.policyViolation));
    }
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiFetch<{ actions: CockpitAction[] }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/actions${qs}`,
    );
  },
  submitFeedback: (
    orgId: string,
    actionId: string,
    payload: {
      signal: CockpitFeedbackSignal;
      reasonCode?: CockpitFeedbackReasonCode;
      note?: string;
    },
  ) =>
    apiFetch<{ feedback: CockpitFeedbackEntry }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/actions/${encodeURIComponent(actionId)}/feedback`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  listFeedback: (
    orgId: string,
    opts?: { action?: string; signal?: CockpitFeedbackSignal; limit?: number },
  ) => {
    const params = new URLSearchParams();
    if (opts?.action) params.set("action", opts.action);
    if (opts?.signal) params.set("signal", opts.signal);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiFetch<{ feedback: CockpitFeedbackEntry[] }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/feedback${qs}`,
    );
  },
  feedbackExportUrl: (orgId: string) =>
    `${ACTION_LEDGER_URL}/v1/orgs/${encodeURIComponent(orgId)}/feedback?format=jsonl&limit=200`,
  getAction: (orgId: string, actionId: string) =>
    apiFetch<{ action: CockpitAction; receipts: CockpitReceipt[] }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/actions/${encodeURIComponent(actionId)}`,
    ),
  decide: (
    orgId: string,
    actionId: string,
    payload: {
      verdict: "approve" | "decline";
      payloadSha256: string;
      declineReason?: DeclineReasonCode;
      note?: string;
    },
  ) =>
    apiFetch<{ action: CockpitAction }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/actions/${encodeURIComponent(actionId)}/decide`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  reconcile: (
    orgId: string,
    actionId: string,
    payload: {
      resolution: "confirmed_succeeded" | "confirmed_failed" | "compensated";
      providerRef?: string;
      note: string;
    },
  ) =>
    apiFetch<{ action: CockpitAction }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/actions/${encodeURIComponent(actionId)}/reconcile`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  listReceipts: (orgId: string, opts?: { afterSeq?: number; limit?: number; verify?: boolean }) => {
    const params = new URLSearchParams();
    if (opts?.afterSeq !== undefined) params.set("afterSeq", String(opts.afterSeq));
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.verify) params.set("verify", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiFetch<{
      receipts: CockpitReceipt[];
      verification: {
        ok: boolean;
        count: number;
        headSeq: number;
        headHash: string;
        errors: Array<{ index: number; seq: number; reason: string }>;
      };
    }>(`/v1/orgs/${encodeURIComponent(orgId)}/receipts${qs}`);
  },
  getControls: (orgId: string) =>
    apiFetch<ControlsResponse>(`/v1/orgs/${encodeURIComponent(orgId)}/controls`),
  updatePolicy: (orgId: string, rules: ControlsResponse["policy"]["rules"]) =>
    apiFetch<{ policy: ControlsResponse["policy"] }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/policy`,
      { method: "PUT", body: JSON.stringify({ rules }) },
    ),
  engageSwitch: (
    orgId: string,
    payload: { scope: "org" | "agent" | "action"; target?: string; reason: string },
  ) =>
    apiFetch<{ id: string }>(`/v1/orgs/${encodeURIComponent(orgId)}/kill-switches`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  releaseSwitch: (orgId: string, switchId: string) =>
    apiFetch<{ id: string }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/kill-switches/${encodeURIComponent(switchId)}`,
      { method: "DELETE" },
    ),
  createApiKey: (orgId: string, payload: { name: string; agentId: string; env: "live" | "dev" }) =>
    apiFetch<{ id: string; rawKey: string; prefix: string; agentId: string }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/api-keys`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  revokeApiKey: (orgId: string, keyId: string) =>
    apiFetch<{ id: string }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/api-keys/${encodeURIComponent(keyId)}`,
      { method: "DELETE" },
    ),
  getBrief: (orgId: string) =>
    apiFetch<BriefResponse>(`/v1/orgs/${encodeURIComponent(orgId)}/brief`),
};
