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
import { extractSafeEvidence, projectDecisionCard, safeTraceUrl } from "../../lib/impact-preview";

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
      const targetOrg =
        (requestedOrg && me.orgs.some((o) => o.id === requestedOrg) ? requestedOrg : null) ??
        me.orgs[0]?.id ??
        null;
      setOrgId(targetOrg);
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
      setError(err instanceof Error ? err.message : "Failed to load queue");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Expand and scroll when clicking DecisionCard's built-in "View details →" (#details-<id>) anchor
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

  // Live SSE auto-refresh (paused while hidden; automatically yields to polling on serverless HTTP 204)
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
        } catch {
          // ignore malformed heartbeat frames
        }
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
      setError(err instanceof Error ? err.message : "Failed to approve action");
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
      setError(err instanceof Error ? err.message : "Failed to decline action");
    }
  }

  async function onReconcile(
    a: CockpitAction,
    resolution: "confirmed_succeeded" | "confirmed_failed" | "compensated",
  ) {
    if (!orgId) return;
    try {
      setError(null);
      const note = reconcileNotes[a.id]?.trim() || `Marked ${resolution} in Cockpit`;
      const providerRef = reconcileRefs[a.id]?.trim() || undefined;
      await cockpitApi.reconcile(orgId, a.id, {
        resolution,
        note,
        ...(providerRef ? { providerRef } : {}),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reconcile action");
    }
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-2xl flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Needs you</h1>
          <p className="text-sm text-ds-muted">
            {policyAlerts.length > 0 ? `${policyAlerts.length} policy alerts · ` : ""}
            {unknownOutcomes.length} needs resolution · {waiting.length} waiting for approval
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
            {error} —{" "}
            <a href="/sign-in" className="underline">
              Sign in first
            </a>
            .
          </CardContent>
        </Card>
      ) : null}

      {focusedAction ? (
        <section aria-label="Focused action" className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold tracking-wider text-ds-muted uppercase">
            Linked action (already resolved)
          </h2>
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">
                  {focusedAction.summary ?? focusedAction.action}
                </CardTitle>
                <Badge tone="neutral">{focusedAction.status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm text-ds-muted">
              <p>
                Target <span className="aui-mono">{focusedAction.target}</span> · Agent{" "}
                <span className="aui-mono">{focusedAction.agentName ?? focusedAction.agentId}</span>
              </p>
              <a href="/ledger" className="text-xs underline">
                Inspect full receipt chain in Ledger →
              </a>
            </CardContent>
          </Card>
        </section>
      ) : null}

      {policyAlerts.length > 0 ? (
        <section aria-label="Policy alerts" className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold tracking-wider text-ds-danger uppercase">
            Policy alerts (observed bypass or deny match)
          </h2>
          {policyAlerts.map((a) => {
            const traceHref = safeTraceUrl(a);
            return (
              <Card key={a.id} className="border-ds-danger/60">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-base">{a.summary ?? a.action}</CardTitle>
                    <Badge tone="err">policy_violation</Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-sm text-ds-muted">
                  <p>
                    Action <span className="aui-mono">{a.action}</span> on{" "}
                    <span className="aui-mono">{a.target}</span> · Agent{" "}
                    <span className="aui-mono">{a.agentName ?? a.agentId}</span>
                  </p>
                  {a.rationale ? (
                    <p className="text-xs text-ds-foreground">Why: {a.rationale}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <a href="/activity" className="underline">
                      Review &amp; coach in Activity →
                    </a>
                    {traceHref ? (
                      <a href={traceHref} target="_blank" rel="noreferrer" className="underline">
                        Open full trace →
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
        <section aria-label="Needs resolution" className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold tracking-wider text-ds-warning uppercase">
            Needs resolution (uncertain external effect)
          </h2>
          {unknownOutcomes.map((a) => (
            <Card key={a.id} className="border-ds-warning/50">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base">{a.summary ?? a.action}</CardTitle>
                  <Badge tone="warn">outcome_unknown</Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-sm text-ds-muted">
                  Target <span className="aui-mono">{a.target}</span> · Agent{" "}
                  <span className="aui-mono">{a.agentName ?? a.agentId}</span>
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    aria-label="Provider reference (optional)"
                    placeholder="Provider reference (optional, e.g. re_123)"
                    value={reconcileRefs[a.id] ?? ""}
                    onChange={(e) =>
                      setReconcileRefs((prev) => ({ ...prev, [a.id]: e.target.value }))
                    }
                  />
                  <Input
                    aria-label="Reconciliation note"
                    placeholder="Reconciliation note (e.g. checked Gorgias / Stripe)"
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
                    Confirmed succeeded
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void onReconcile(a, "confirmed_failed")}
                  >
                    Confirmed no effect
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void onReconcile(a, "compensated")}
                  >
                    Compensated / reversed
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}

      <section aria-label="Waiting approvals" className="flex flex-col gap-4">
        {waiting.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-ds-muted">
              All clear — no actions waiting for your approval.
            </CardContent>
          </Card>
        ) : (
          waiting.map((a) => {
            const card = projectDecisionCard(a);
            const evidence = extractSafeEvidence(a, `#details-${a.id}`);
            const traceHref = safeTraceUrl(a);
            const isExpanded = expandedId === a.id;
            return (
              <div key={a.id} className="flex flex-col gap-2">
                {evidence ? <EvidenceThumb {...evidence} className="max-h-48 w-full" /> : null}
                <DecisionCard
                  eyebrow={card.eyebrow}
                  urgencyLabel={`${a.risk} risk`}
                  highRisk={a.risk === "high" || a.risk === "critical"}
                  headline={card.headline}
                  artifact={<ImpactPreview {...card.impact} />}
                  trustLine={card.trustLine}
                  primaryLabel="Approve & issue warrant"
                  onPrimary={() => void onApprove(a)}
                  declineLabel="Decline"
                  onDecline={() => setDecliningId(decliningId === a.id ? null : a.id)}
                  detailsHref={`#details-${a.id}`}
                />
                <div className="flex flex-wrap items-center justify-end gap-4">
                  {traceHref ? (
                    <a
                      href={traceHref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-ds-muted underline hover:text-ds-foreground"
                    >
                      Open full trace →
                    </a>
                  ) : null}
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={isExpanded ? `details-${a.id}` : undefined}
                    className="text-xs text-ds-muted underline"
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
                    {isExpanded
                      ? "Hide cryptographic proof & payload"
                      : "Inspect cryptographic proof & payload"}
                  </button>
                </div>
                {isExpanded ? (
                  <div id={`details-${a.id}`} className="flex flex-col gap-2">
                    <ReceiptAuditSection
                      audit={{
                        requestId: a.id,
                        revision: 1,
                        previewDigest: a.payloadSha256,
                        policyBundle: a.policyReason,
                      }}
                    />
                    <pre className="overflow-x-auto rounded-md border border-ds-line bg-ds-subtle p-3 text-xs text-ds-foreground">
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
