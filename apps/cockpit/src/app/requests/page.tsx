"use client";

import { useCallback, useEffect, useState } from "react";
import {
  DecisionCard,
  DeclineReasonPicker,
  EvidenceThumb,
  ImpactPreview,
  ReceiptAuditSection,
  type DeclineReasonCode,
} from "@archwayai/ui/decision";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input } from "@archwayai/ui/ui";
import { ACTION_LEDGER_URL, cockpitApi, type CockpitAction } from "../../lib/api";
import {
  formatSentence,
  humanizeAttestation,
  humanizeRisk,
  humanizeStatus,
  statusBadgeTone,
} from "../../lib/format";
import { extractSafeEvidence, projectDecisionCard, safeTraceUrl } from "../../lib/impact-preview";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  withOrgParam,
  writeStoredOrgId,
} from "../../lib/org-selection";

function queueSummaryText(alerts: number, unknown: number, waiting: number): string {
  const parts: string[] = [];
  if (alerts > 0) parts.push(`${alerts} policy ${alerts === 1 ? "alert" : "alerts"}`);
  if (unknown > 0) parts.push(`${unknown} ${unknown === 1 ? "outcome" : "outcomes"} to check`);
  if (waiting > 0) parts.push(`${waiting} waiting for approval`);
  return parts.length > 0 ? parts.join(" · ") : "Nothing waiting right now.";
}

export default function RequestsPage() {
  const [orgId, setOrgId] = useState<string | null>(null);
  const [actions, setActions] = useState<CockpitAction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);
  const [decliningId, setDecliningId] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState<DeclineReasonCode>("missing_business_rule");
  const [declineNote, setDeclineNote] = useState("");
  const [focusedAction, setFocusedAction] = useState<CockpitAction | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reconcileNotes, setReconcileNotes] = useState<Record<string, string>>({});
  const [reconcileRefs, setReconcileRefs] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setError(null);
      const search =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const requestedOrg = search?.get("org") || null;
      const requestedAction = search?.get("action") || null;

      const me = await cockpitApi.me();
      const targetOrg = resolveSelectedOrgId(me.orgs, {
        queryOrg: requestedOrg ?? readUrlOrgParam(),
        storedOrg: readStoredOrgId(),
      });
      setOrgId(targetOrg);
      writeStoredOrgId(targetOrg);
      if (!targetOrg) return;

      const [pendingRes, unknownRes, violationRes] = await Promise.all([
        cockpitApi.listActions(targetOrg, { status: "pending_approval", limit: 500 }),
        cockpitApi.listActions(targetOrg, { status: "outcome_unknown", limit: 500 }),
        cockpitApi.listActions(targetOrg, { policyViolation: true, limit: 100 }),
      ]);
      const combined = new Map<string, CockpitAction>();
      for (const a of [...violationRes.actions, ...unknownRes.actions, ...pendingRes.actions]) {
        combined.set(a.id, a);
      }
      if (requestedAction && !combined.has(requestedAction)) {
        try {
          const single = await cockpitApi.getAction(targetOrg, requestedAction);
          if (
            single.action.status === "pending_approval" ||
            single.action.status === "outcome_unknown"
          ) {
            const pinned = new Map<string, CockpitAction>([[single.action.id, single.action]]);
            for (const [k, v] of combined) pinned.set(k, v);
            combined.clear();
            for (const [k, v] of pinned) combined.set(k, v);
            setFocusedAction(null);
          } else {
            setFocusedAction(single.action);
            setExpandedId((prev) => prev ?? single.action.id);
          }
        } catch {
          setFocusedAction(null);
        }
      } else {
        setFocusedAction(null);
      }
      if (requestedAction && combined.has(requestedAction)) {
        setExpandedId((prev) => prev ?? requestedAction);
      }
      setActions(Array.from(combined.values()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load approvals");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOrgChange = () => void load();
    window.addEventListener(ORG_CHANGE_EVENT, onOrgChange);
    window.addEventListener("popstate", onOrgChange);
    return () => {
      window.removeEventListener(ORG_CHANGE_EVENT, onOrgChange);
      window.removeEventListener("popstate", onOrgChange);
    };
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncDetailsHash = () => {
      const hash = window.location.hash;
      if (!hash.startsWith("#details-")) return;
      const targetId = hash.slice("#details-".length);
      if (!targetId) return;
      setExpandedId(targetId);
      requestAnimationFrame(() => {
        document.getElementById(`details-${targetId}`)?.scrollIntoView({ behavior: "smooth" });
      });
    };
    syncDetailsHash();
    window.addEventListener("hashchange", syncDetailsHash);
    return () => window.removeEventListener("hashchange", syncDetailsHash);
  }, []);

  useEffect(() => {
    if (!orgId) return;
    let es: EventSource | null = null;
    let sseDisabled = typeof EventSource === "undefined";

    const closeStream = () => {
      if (!es) return;
      es.close();
      es = null;
      setLiveConnected(false);
    };

    const openStream = () => {
      if (sseDisabled || es || document.visibilityState !== "visible") return;
      const stream = new EventSource(
        `${ACTION_LEDGER_URL}/v1/orgs/${encodeURIComponent(orgId)}/events`,
        { withCredentials: true },
      );
      stream.addEventListener("open", () => setLiveConnected(true));
      stream.addEventListener("message", (evt: MessageEvent) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as { type?: string };
          if (parsed.type && parsed.type !== "connected") {
            void load();
          }
        } catch {}
      });
      stream.addEventListener("error", () => {
        setLiveConnected(false);
        // HTTP 204 (serverless disableSse) sets readyState === CLOSED per WHATWG HTML spec.
        if (stream.readyState === EventSource.CLOSED) {
          sseDisabled = true;
          closeStream();
        }
      });
      es = stream;
    };

    openStream();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load();
        openStream();
      } else {
        closeStream();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    const fallbackTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 15_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(fallbackTimer);
      closeStream();
    };
  }, [orgId, load]);

  const policyAlerts = actions.filter((a) => a.policyViolation);
  const unknownOutcomes = actions.filter((a) => a.status === "outcome_unknown");
  const waiting = actions.filter((a) => a.status === "pending_approval");

  async function onApprove(a: CockpitAction) {
    if (!orgId) return;
    try {
      setError(null);
      await cockpitApi.decide(orgId, a.id, { verdict: "approve", payloadSha256: a.payloadSha256 });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not approve action");
    }
  }

  async function onSubmitDecline(a: CockpitAction) {
    if (!orgId) return;
    try {
      setError(null);
      await cockpitApi.decide(orgId, a.id, {
        verdict: "decline",
        payloadSha256: a.payloadSha256,
        declineReason,
        note: declineNote || undefined,
      });
      setDecliningId(null);
      setDeclineNote("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not decline action");
    }
  }

  async function onReconcile(
    a: CockpitAction,
    resolution: "confirmed_succeeded" | "confirmed_failed" | "compensated",
  ) {
    if (!orgId) return;
    try {
      setError(null);
      const defaultNote =
        resolution === "confirmed_succeeded"
          ? "Confirmed done in Cockpit"
          : resolution === "confirmed_failed"
            ? "Confirmed did not run in Cockpit"
            : "Marked reversed in Cockpit";
      const note = reconcileNotes[a.id]?.trim() || defaultNote;
      const providerRef = reconcileRefs[a.id]?.trim() || undefined;
      await cockpitApi.reconcile(orgId, a.id, {
        resolution,
        note,
        ...(providerRef ? { providerRef } : {}),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update outcome");
    }
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-2xl flex-col gap-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Needs you</h1>
          <p className="mt-0.5 text-sm text-ds-muted">
            {queueSummaryText(policyAlerts.length, unknownOutcomes.length, waiting.length)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {liveConnected ? <Badge tone="ok">Live</Badge> : null}
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <Card>
          <CardContent className="pt-4 text-sm text-ds-danger">
            {formatSentence(error)}{" "}
            <a href="/sign-in" className="underline">
              Sign in
            </a>{" "}
            to continue.
          </CardContent>
        </Card>
      ) : null}

      {focusedAction ? (
        <section aria-label="Focused action" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-sm font-semibold text-ds-muted">Selected action</h2>
          {(() => {
            const focusedTraceHref = safeTraceUrl(focusedAction);
            const focusedEvidence = extractSafeEvidence(focusedAction);
            const focusedExpanded = expandedId === focusedAction.id;
            const focusedAtt = humanizeAttestation(focusedAction.attestation);
            return (
              <Card className="min-w-0 overflow-hidden">
                <CardHeader>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <CardTitle className="min-w-0 flex-1 break-words text-base">
                      {focusedAction.summary ?? focusedAction.action}
                    </CardTitle>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {focusedAction.policyViolation ? (
                        <Badge tone="err">Policy alert</Badge>
                      ) : null}
                      <Badge tone={statusBadgeTone(focusedAction.status)}>
                        {humanizeStatus(focusedAction.status)}
                      </Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-3 text-sm text-ds-muted">
                  <p className="min-w-0 break-words text-xs">
                    <span>{focusedAtt.label}</span>
                    {" · "}
                    <span className="break-all">
                      {focusedAction.agentName ?? focusedAction.agentId}
                    </span>
                    {" · "}
                    <span className="aui-mono break-all">{focusedAction.action}</span>
                    {" · "}
                    <span className="aui-mono break-all">{focusedAction.target}</span>
                  </p>
                  {focusedAction.rationale ? (
                    <p className="border-l-2 border-ds-line pl-3 text-xs break-words text-ds-foreground">
                      {focusedAction.rationale}
                    </p>
                  ) : null}
                  {focusedEvidence ? (
                    <EvidenceThumb {...focusedEvidence} className="max-h-48 max-w-xs" />
                  ) : null}
                  {focusedAction.outcome ? (
                    <p className="text-xs break-words text-ds-muted">
                      Outcome {humanizeStatus(focusedAction.outcome.status).toLowerCase()}
                      {focusedAction.outcome.summary ? `. ${focusedAction.outcome.summary}` : "."}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                    <a
                      href={withOrgParam("/ledger", orgId)}
                      className="underline hover:text-ds-foreground"
                    >
                      View receipts
                    </a>
                    {focusedTraceHref ? (
                      <a
                        href={focusedTraceHref}
                        target="_blank"
                        rel="noreferrer"
                        className="underline hover:text-ds-foreground"
                      >
                        Open trace
                      </a>
                    ) : null}
                    <button
                      type="button"
                      aria-expanded={focusedExpanded}
                      aria-controls={focusedExpanded ? `details-${focusedAction.id}` : undefined}
                      className="underline hover:text-ds-foreground"
                      onClick={() => setExpandedId(focusedExpanded ? null : focusedAction.id)}
                    >
                      {focusedExpanded ? "Hide details" : "Show details"}
                    </button>
                  </div>
                  {focusedExpanded ? (
                    <div id={`details-${focusedAction.id}`} className="flex min-w-0 flex-col gap-2">
                      <ReceiptAuditSection
                        title="Verification details"
                        audit={{
                          requestId: focusedAction.id,
                          revision: 1,
                          previewDigest: focusedAction.payloadSha256,
                          policyBundle: focusedAction.policyReason,
                        }}
                      />
                      <pre className="aui-mono overflow-x-auto rounded-md border border-ds-line bg-ds-subtle p-3 text-xs text-ds-foreground">
                        {JSON.stringify(
                          {
                            target: focusedAction.target,
                            input: focusedAction.input,
                            ...(focusedAction.outcome ? { outcome: focusedAction.outcome } : {}),
                            ...(focusedAction.trace ? { trace: focusedAction.trace } : {}),
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })()}
        </section>
      ) : null}

      {policyAlerts.length > 0 ? (
        <section aria-label="Policy alerts" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-sm font-semibold text-ds-danger">Policy alerts</h2>
          {policyAlerts.map((a) => {
            const traceHref = safeTraceUrl(a);
            return (
              <Card key={a.id} className="min-w-0 overflow-hidden border-ds-danger/60">
                <CardHeader>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <CardTitle className="min-w-0 flex-1 break-words text-base">
                      {a.summary ?? a.action}
                    </CardTitle>
                    <Badge tone="err">Policy alert</Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-2.5 text-sm text-ds-muted">
                  <p className="min-w-0 break-words text-xs">
                    <span className="break-all">{a.agentName ?? a.agentId}</span>
                    {" · "}
                    <span className="aui-mono break-all">{a.action}</span>
                    {" · "}
                    <span className="aui-mono break-all">{a.target}</span>
                  </p>
                  {a.rationale ? (
                    <p className="border-l-2 border-ds-line pl-3 text-xs break-words text-ds-foreground">
                      {a.rationale}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <a
                      href={withOrgParam("/activity", orgId)}
                      className="underline hover:text-ds-foreground"
                    >
                      Review in Activity
                    </a>
                    {traceHref ? (
                      <a
                        href={traceHref}
                        target="_blank"
                        rel="noreferrer"
                        className="underline hover:text-ds-foreground"
                      >
                        Open trace
                      </a>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </section>
      ) : null}

      {unknownOutcomes.length > 0 ? (
        <section aria-label="Needs resolution" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-sm font-semibold text-ds-warning">Check outcome</h2>
          {unknownOutcomes.map((a) => (
            <Card key={a.id} className="min-w-0 overflow-hidden border-ds-warning/50">
              <CardHeader>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <CardTitle className="min-w-0 flex-1 break-words text-base">
                    {a.summary ?? a.action}
                  </CardTitle>
                  <Badge tone="warn">Outcome unknown</Badge>
                </div>
              </CardHeader>
              <CardContent className="flex min-w-0 flex-col gap-3">
                <p className="min-w-0 break-words text-xs text-ds-muted">
                  <span className="break-all">{a.agentName ?? a.agentId}</span>
                  {" · "}
                  <span className="aui-mono break-all">{a.target}</span>
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    aria-label="Optional reference ID"
                    placeholder="Optional reference ID"
                    value={reconcileRefs[a.id] ?? ""}
                    onChange={(e) =>
                      setReconcileRefs((prev) => ({ ...prev, [a.id]: e.target.value }))
                    }
                  />
                  <Input
                    aria-label="Optional outcome note"
                    placeholder="Optional note on what happened"
                    value={reconcileNotes[a.id] ?? ""}
                    onChange={(e) =>
                      setReconcileNotes((prev) => ({ ...prev, [a.id]: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void onReconcile(a, "confirmed_succeeded")}
                  >
                    Confirmed done
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void onReconcile(a, "confirmed_failed")}
                  >
                    Did not run
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void onReconcile(a, "compensated")}
                  >
                    Reversed
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}

      <section aria-label="Waiting approvals" className="flex min-w-0 flex-col gap-4">
        {waiting.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-ds-muted">
              No actions waiting for approval.
            </CardContent>
          </Card>
        ) : (
          waiting.map((a) => {
            const card = projectDecisionCard(a);
            const evidence = extractSafeEvidence(a, `#details-${a.id}`);
            const traceHref = safeTraceUrl(a);
            const isExpanded = expandedId === a.id;
            return (
              <div key={a.id} className="flex min-w-0 flex-col gap-2">
                {evidence ? <EvidenceThumb {...evidence} className="max-h-48 w-full" /> : null}
                <DecisionCard
                  eyebrow={card.eyebrow}
                  urgencyLabel={`${humanizeRisk(a.risk)} risk`}
                  highRisk={a.risk === "high" || a.risk === "critical"}
                  headline={card.headline}
                  artifact={<ImpactPreview {...card.impact} />}
                  trustLine={card.trustLine}
                  primaryLabel="Approve"
                  onPrimary={() => void onApprove(a)}
                  declineLabel="Decline"
                  onDecline={() => setDecliningId(decliningId === a.id ? null : a.id)}
                  detailsHref={`#details-${a.id}`}
                />
                <div className="flex flex-wrap items-center justify-end gap-4 px-1">
                  {traceHref ? (
                    <a
                      href={traceHref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-ds-muted underline hover:text-ds-foreground"
                    >
                      Open trace
                    </a>
                  ) : null}
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={isExpanded ? `details-${a.id}` : undefined}
                    className="text-xs text-ds-muted underline hover:text-ds-foreground"
                    onClick={() => {
                      if (isExpanded && window.location.hash === `#details-${a.id}`) {
                        window.history.replaceState(
                          null,
                          "",
                          `${window.location.pathname}${window.location.search}`,
                        );
                      }
                      setExpandedId(isExpanded ? null : a.id);
                    }}
                  >
                    {isExpanded ? "Hide verification details" : "Verification and payload"}
                  </button>
                </div>
                {isExpanded ? (
                  <div id={`details-${a.id}`} className="flex min-w-0 flex-col gap-2">
                    <ReceiptAuditSection
                      title="Verification details"
                      audit={{
                        requestId: a.id,
                        revision: 1,
                        previewDigest: a.payloadSha256,
                        policyBundle: a.policyReason,
                      }}
                    />
                    <pre className="aui-mono overflow-x-auto rounded-md border border-ds-line bg-ds-subtle p-3 text-xs text-ds-foreground">
                      {JSON.stringify({ target: a.target, input: a.input }, null, 2)}
                    </pre>
                  </div>
                ) : null}
                {decliningId === a.id ? (
                  <DeclineReasonPicker
                    selected={declineReason}
                    onSelect={setDeclineReason}
                    noteValue={declineNote}
                    onNoteChange={setDeclineNote}
                    onCancel={() => setDecliningId(null)}
                    onSubmit={() => void onSubmitDecline(a)}
                  />
                ) : null}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
