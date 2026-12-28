import type { ActionLedgerService, ActionView } from "@archwayai/action-ledger-server";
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

type ResponseOf<Method extends Exclude<keyof ActionLedgerService, "events">> = Awaited<
  ReturnType<ActionLedgerService[Method]>
>;

export type CockpitAttestation = ActionView["attestation"];
export type CockpitFeedbackEntry = ResponseOf<"listFeedback">[number];
export type CockpitFeedbackSignal = CockpitFeedbackEntry["signal"];
export type CockpitFeedbackReasonCode = NonNullable<CockpitFeedbackEntry["reasonCode"]>;

// Older action responses may omit observation and outcome metadata.
type OptionalMetadata = "rationale" | "attestation" | "trace" | "outcome" | "policyViolation";
export type CockpitAction = Omit<ActionView, OptionalMetadata | "updatedAt" | "runId" | "status"> &
  Partial<Pick<ActionView, OptionalMetadata>> & { status: string };
type Receipt = ResponseOf<"listReceipts">[number];
export type CockpitReceipt = Omit<Receipt, "verb" | "actorType"> & {
  verb: string;
  actorType: string;
};
export type ControlsResponse = ResponseOf<"getControlsForHuman">;
type Brief = ResponseOf<"getExecutiveBrief">;
export type BriefResponse = Pick<Brief, "counts" | "notableDecisions"> & Partial<Brief>;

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
export class ConnectionError extends Error {}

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

function orgPath(orgId: string, path: string) {
  return `/v1/orgs/${encodeURIComponent(orgId)}/${path}`;
}

function actionPath(orgId: string, actionId: string) {
  return orgPath(orgId, `actions/${encodeURIComponent(actionId)}`);
}

function query(values: Record<string, string | number | boolean | undefined>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") params.set(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

function post(body: unknown) {
  return { method: "POST", body: JSON.stringify(body) };
}

export const cockpitApi = {
  me: () => apiFetch<MeResponse>("/v1/me"),
  signIn: (email: string, password: string) =>
    apiFetch<{ user: { id: string } }>("/api/auth/sign-in/email", post({ email, password })),
  signInWithGoogle: (callbackURL = "/requests", errorCallbackURL = "/sign-in") =>
    apiFetch<{ url?: string; redirect: boolean }>(
      "/api/auth/sign-in/social",
      post({ provider: "google", callbackURL, errorCallbackURL }),
    ),
  signOut: () => apiFetch<{ success?: boolean }>("/api/auth/sign-out", post({})),
  listActions: (
    orgId: string,
    opts?: {
      status?: string;
      attestation?: CockpitAttestation;
      policyViolation?: boolean;
      limit?: number;
    },
  ) => {
    const qs = query({
      status: opts?.status,
      attestation: opts?.attestation,
      policyViolation: opts?.policyViolation,
      limit: opts?.limit,
    });
    return apiFetch<{ actions: CockpitAction[] }>(orgPath(orgId, "actions") + qs);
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
      `${actionPath(orgId, actionId)}/feedback`,
      post(payload),
    ),
  listFeedback: (
    orgId: string,
    opts?: { action?: string; signal?: CockpitFeedbackSignal; limit?: number },
  ) => {
    const qs = query({ action: opts?.action, signal: opts?.signal, limit: opts?.limit });
    return apiFetch<{ feedback: CockpitFeedbackEntry[] }>(orgPath(orgId, "feedback") + qs);
  },
  feedbackExportUrl: (orgId: string) =>
    `${ACTION_LEDGER_URL}/v1/orgs/${encodeURIComponent(orgId)}/feedback?format=jsonl&limit=200`,
  getAction: (orgId: string, actionId: string) =>
    apiFetch<{ action: CockpitAction; receipts: CockpitReceipt[] }>(actionPath(orgId, actionId)),
  decide: (
    orgId: string,
    actionId: string,
    payload: {
      verdict: "approve" | "decline";
      payloadSha256: string;
      declineReason?: DeclineReasonCode;
      note?: string;
    },
  ) => apiFetch<{ action: CockpitAction }>(`${actionPath(orgId, actionId)}/decide`, post(payload)),
  reconcile: (
    orgId: string,
    actionId: string,
    payload: {
      resolution: "confirmed_succeeded" | "confirmed_failed" | "compensated";
      providerRef?: string;
      note: string;
    },
  ) =>
    apiFetch<{ action: CockpitAction }>(`${actionPath(orgId, actionId)}/reconcile`, post(payload)),
  listReceipts: (orgId: string, opts?: { afterSeq?: number; limit?: number; verify?: boolean }) => {
    const qs = query({
      afterSeq: opts?.afterSeq,
      limit: opts?.limit,
      verify: opts?.verify || undefined,
    });
    return apiFetch<ResponseOf<"listReceiptsWithSummary">>(orgPath(orgId, "receipts") + qs);
  },
  getControls: (orgId: string) => apiFetch<ControlsResponse>(orgPath(orgId, "controls")),
  updatePolicy: (orgId: string, rules: ControlsResponse["policy"]["rules"]) =>
    apiFetch<{ policy: ControlsResponse["policy"] }>(orgPath(orgId, "policy"), {
      method: "PUT",
      body: JSON.stringify({ rules }),
    }),
  engageSwitch: (
    orgId: string,
    payload: { scope: "org" | "agent" | "action"; target?: string; reason: string },
  ) => apiFetch<{ id: string }>(orgPath(orgId, "kill-switches"), post(payload)),
  releaseSwitch: (orgId: string, switchId: string) =>
    apiFetch<{ id: string }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/kill-switches/${encodeURIComponent(switchId)}`,
      { method: "DELETE" },
    ),
  createApiKey: (orgId: string, payload: { name: string; agentId: string; env: "live" | "dev" }) =>
    apiFetch<{ id: string; rawKey: string; prefix: string; agentId: string }>(
      orgPath(orgId, "api-keys"),
      post(payload),
    ),
  revokeApiKey: (orgId: string, keyId: string) =>
    apiFetch<{ id: string }>(
      `/v1/orgs/${encodeURIComponent(orgId)}/api-keys/${encodeURIComponent(keyId)}`,
      { method: "DELETE" },
    ),
  getBrief: (orgId: string) => apiFetch<BriefResponse>(orgPath(orgId, "brief")),
};
