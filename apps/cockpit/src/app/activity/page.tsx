"use client";

import { useCallback, useEffect, useState } from "react";
import { EvidenceThumb } from "@archwayai/ui/decision";
import { Badge, Button, Card, CardContent, Input } from "@archwayai/ui/ui";
import {
  cockpitApi,
  type CockpitAction,
  type CockpitFeedbackEntry,
  type CockpitFeedbackReasonCode,
  type CockpitFeedbackSignal,
} from "../../lib/api";
import {
  formatSentence,
  formatShortTimestamp,
  humanizeAttestation,
  humanizeFeedbackSignal,
  humanizeStatus,
  statusBadgeTone,
  summarizeFeedback,
} from "../../lib/format";
import { extractSafeEvidence, humanizePolicyReason, safeTraceUrl } from "../../lib/impact-preview";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  withOrgParam,
  writeStoredOrgId,
} from "../../lib/org-selection";

type ActivityFilter = "all" | "agent_reported" | "policy_auto" | "warrant_governed" | "violations";

const REASON_CHIPS: readonly {
  readonly code: CockpitFeedbackReasonCode;
  readonly label: string;
}[] = [
  { code: "great_judgment", label: "Good judgment" },
  { code: "outcome_confirmed", label: "Outcome confirmed" },
  { code: "missing_business_rule", label: "Missing rule" },
  { code: "wrong_judgment", label: "Wrong call" },
  { code: "wrong_tone_or_creative", label: "Wrong tone" },
  { code: "bad_or_stale_data", label: "Stale data" },
  { code: "timing_only", label: "Wrong timing" },
];

const ROUTINE_STATUSES = new Set(["recorded", "succeeded", "unknown", "positive"]);

function shouldShowPolicyReason(action: CockpitAction): boolean {
  if (!action.policyReason) return false;
  if (action.policyReason === "unmanaged_action_observed") return false;
  if (action.policyReason === "policy_auto_allowed" && action.attestation === "policy_auto") {
    return false;
  }
  return true;
}

export default function ActivityPage() {
  const [orgId, setOrgId] = useState<string | null>(null);
  const [actions, setActions] = useState<CockpitAction[]>([]);
  const [feedbackByAction, setFeedbackByAction] = useState<Record<string, CockpitFeedbackEntry[]>>(
    {},
  );
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [coachingId, setCoachingId] = useState<string | null>(null);
  const [coachSignal, setCoachSignal] = useState<CockpitFeedbackSignal>("direct");
  const [coachReason, setCoachReason] = useState<CockpitFeedbackReasonCode | undefined>(undefined);
  const [coachNote, setCoachNote] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const me = await cockpitApi.me();
      const activeOrg = resolveSelectedOrgId(me.orgs, {
        queryOrg: readUrlOrgParam(),
        storedOrg: readStoredOrgId(),
      });
      setOrgId(activeOrg);
      writeStoredOrgId(activeOrg);
      if (!activeOrg) return;
      const query =
        filter === "violations"
          ? { policyViolation: true, limit: 100 }
          : filter === "all"
            ? { limit: 100 }
            : { attestation: filter, limit: 100 };
      const [actRes, fbRes] = await Promise.all([
        cockpitApi.listActions(activeOrg, query),
        cockpitApi.listFeedback(activeOrg, { limit: 200 }),
      ]);
      setActions(actRes.actions);
      const grouped: Record<string, CockpitFeedbackEntry[]> = {};
      for (const item of fbRes.feedback) {
        (grouped[item.actionId] ??= []).push(item);
      }
      setFeedbackByAction(grouped);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load activity");
    }
  }, [filter]);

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

  async function quickFeedback(actionId: string, signal: CockpitFeedbackSignal) {
    if (!orgId) return;
    try {
      setError(null);
      await cockpitApi.submitFeedback(orgId, actionId, { signal });
      setFlash("Saved feedback.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save feedback");
    }
  }

  async function submitDetailedFeedback(actionId: string) {
    if (!orgId) return;
    try {
      setError(null);
      await cockpitApi.submitFeedback(orgId, actionId, {
        signal: coachSignal,
        ...(coachReason ? { reasonCode: coachReason } : {}),
        ...(coachNote.trim() ? { note: coachNote.trim() } : {}),
      });
      setCoachingId(null);
      setCoachReason(undefined);
      setCoachNote("");
      setFlash("Saved feedback.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save feedback");
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Activity</h1>
          <p className="mt-0.5 text-sm text-ds-muted">
            Recent agent actions, outcomes, and your feedback.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter agent activity">
        {(
          [
            ["all", "All"],
            ["agent_reported", "Observed"],
            ["policy_auto", "Auto-allowed"],
            ["warrant_governed", "Gated"],
            ["violations", "Alerts"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              filter === key
                ? "border-ds-foreground bg-ds-foreground text-ds-card"
                : "border-ds-line bg-ds-card text-ds-muted hover:text-ds-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {flash ? <p className="text-xs font-medium text-ds-success">{flash}</p> : null}
      {error ? (
        <p className="text-sm text-ds-danger">
          {formatSentence(error)}{" "}
          <a href="/sign-in" className="underline">
            Sign in
          </a>{" "}
          to continue.
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        {actions.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-ds-muted">
              No activity here yet. Connect an agent with{" "}
              <code className="aui-mono">action-ledger hook install claude-code</code> or{" "}
              <code className="aui-mono">ledger.record()</code>.
            </CardContent>
          </Card>
        ) : (
          actions.map((a) => {
            const att = humanizeAttestation(a.attestation);
            const traceHref = safeTraceUrl(a);
            const evidence = extractSafeEvidence(a);
            const groupedFeedback = summarizeFeedback(feedbackByAction[a.id] ?? []);
            const isCoaching = coachingId === a.id;
            const effectiveStatus =
              a.status === "outcome_unknown" ? "outcome_unknown" : (a.outcome?.status ?? a.status);
            const showStatusBadge = !ROUTINE_STATUSES.has(effectiveStatus);
            const title = a.summary ?? `${a.action} on ${a.target}`;
            const showTarget = Boolean(a.target) && !title.includes(a.target);
            const showReason = shouldShowPolicyReason(a);

            return (
              <Card
                key={a.id}
                className={`min-w-0 overflow-hidden${a.policyViolation ? " border-ds-danger/60" : ""}`}
              >
                <CardContent className="flex min-w-0 flex-col gap-3 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="break-words text-sm font-semibold text-ds-foreground">
                        {title}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ds-muted">
                        <Badge tone={att.tone}>{att.label}</Badge>
                        {a.policyViolation ? <Badge tone="err">Policy alert</Badge> : null}
                        {showStatusBadge ? (
                          <Badge tone={statusBadgeTone(effectiveStatus)}>
                            {humanizeStatus(effectiveStatus)}
                          </Badge>
                        ) : null}
                        <span className="break-all">{a.agentName ?? a.agentId}</span>
                        <span>·</span>
                        <span className="aui-mono break-all">{a.action}</span>
                        {showTarget ? (
                          <>
                            <span>·</span>
                            <span className="aui-mono break-all">{a.target}</span>
                          </>
                        ) : null}
                        {showReason ? (
                          <>
                            <span>·</span>
                            <span>{humanizePolicyReason(a.policyReason)}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-xs text-ds-muted">
                      {traceHref ? (
                        <a
                          href={traceHref}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium underline hover:text-ds-foreground"
                        >
                          Open trace
                        </a>
                      ) : null}
                      <span className="aui-num">{formatShortTimestamp(a.createdAt)}</span>
                    </div>
                  </div>

                  {a.rationale ? (
                    <p className="border-l-2 border-ds-line pl-3 text-xs break-words text-ds-muted">
                      {a.rationale}
                    </p>
                  ) : null}

                  {evidence ? <EvidenceThumb {...evidence} className="max-h-44 max-w-xs" /> : null}

                  {a.outcome?.summary ? (
                    <p className="text-xs break-words text-ds-muted">{a.outcome.summary}</p>
                  ) : null}

                  {groupedFeedback.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {groupedFeedback.map((fb) => (
                        <Badge
                          key={fb.key}
                          tone={
                            fb.signal === "reinforce"
                              ? "ok"
                              : fb.signal === "correct"
                                ? "err"
                                : "neutral"
                          }
                        >
                          {fb.count > 1 ? `${fb.label} x${fb.count}` : fb.label}
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5 border-t border-ds-line pt-2.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void quickFeedback(a.id, "reinforce")}
                    >
                      Good call
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCoachingId(isCoaching && coachSignal === "direct" ? null : a.id);
                        setCoachSignal("direct");
                      }}
                    >
                      Guide
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCoachingId(isCoaching && coachSignal === "correct" ? null : a.id);
                        setCoachSignal("correct");
                      }}
                    >
                      Needs change
                    </Button>
                    <a
                      href={withOrgParam(`/requests?action=${encodeURIComponent(a.id)}`, orgId)}
                      className="ml-auto text-xs text-ds-muted underline hover:text-ds-foreground"
                    >
                      Details
                    </a>
                  </div>

                  {isCoaching ? (
                    <div className="flex flex-col gap-2.5 rounded-md border border-ds-line bg-ds-subtle p-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(["reinforce", "direct", "correct"] as const).map((sig) => (
                          <button
                            key={sig}
                            type="button"
                            onClick={() => setCoachSignal(sig)}
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              coachSignal === sig
                                ? "border-ds-foreground bg-ds-foreground text-ds-card"
                                : "border-ds-line bg-ds-card text-ds-muted hover:text-ds-foreground"
                            }`}
                          >
                            {humanizeFeedbackSignal(sig)}
                          </button>
                        ))}
                        <span className="ml-1 text-xs text-ds-muted">
                          Reason and note are optional.
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {REASON_CHIPS.map((chip) => (
                          <button
                            key={chip.code}
                            type="button"
                            onClick={() =>
                              setCoachReason(coachReason === chip.code ? undefined : chip.code)
                            }
                            className={`rounded-full border px-2.5 py-0.5 text-xs ${
                              coachReason === chip.code
                                ? "border-ds-accent bg-ds-accent-soft text-ds-accent"
                                : "border-ds-line bg-ds-card text-ds-muted hover:text-ds-foreground"
                            }`}
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Input
                          aria-label="Optional note for future runs"
                          placeholder="Optional note on what to do next time"
                          value={coachNote}
                          onChange={(e) => setCoachNote(e.target.value)}
                          className="min-w-0 flex-1"
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void submitDetailedFeedback(a.id)}
                        >
                          Save
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setCoachingId(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
