"use client";

import { useCallback, useEffect, useState } from "react";
import { AutonomyLadderBadge, ExecutiveAwarenessList } from "@archwayai/ui/decision";
import { Badge, Card, CardContent } from "@archwayai/ui/ui";
import { cockpitApi, type BriefResponse } from "../../lib/api";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  withOrgParam,
  writeStoredOrgId,
} from "../../lib/org-selection";

/**
 * Strictly read-only Executive Awareness & Autonomy Brief: zero approval buttons by design.
 */
export default function BriefPage() {
  const [orgId, setOrgId] = useState<string | null>(null);
  const [brief, setBrief] = useState<BriefResponse | null>(null);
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
      setBrief(await cockpitApi.getBrief(activeOrg));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load brief");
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

  const rows = (brief?.notableDecisions ?? []).map((d) => ({
    id: d.id,
    timeLabel: new Date(d.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    actorLabel: `${d.actorLabel} (${d.channel})`,
    summary: `${d.verdict.toUpperCase()} ${d.action} on ${d.target}${d.declineReason ? ` — ${d.declineReason}` : ""}`,
    inspectHref: withOrgParam("/ledger", orgId),
  }));

  const rollup = brief?.autonomyRollup ?? [];

  return (
    <div className="flex flex-col gap-6" data-read-only="true">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">
            Executive brief
          </h1>
          <p className="text-sm text-ds-muted">
            Read-only agent autonomy rollup, coverage, reinforcement signals, and recent verdicts.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {orgId ? (
            <a
              href={cockpitApi.feedbackExportUrl(orgId)}
              download="action-ledger-feedback.jsonl"
              className="rounded-md border border-ds-line bg-ds-card px-3 py-1.5 text-xs font-medium text-ds-foreground hover:bg-ds-subtle"
            >
              Export RL/eval JSONL →
            </a>
          ) : null}
        </div>
      </div>

      {error ? <p className="text-sm text-ds-danger">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {(
          [
            ["Succeeded", brief?.counts["succeeded"]],
            ["Observed", brief?.counts["recorded"]],
            ["Waiting", brief?.counts["pending_approval"]],
            ["Policy alerts", brief?.policyViolations],
            [
              "Feedback (+/−)",
              brief
                ? `${brief.feedbackCounts?.["reinforce"] ?? 0} / ${brief.feedbackCounts?.["correct"] ?? 0}`
                : "-",
            ],
          ] as const
        ).map(([label, val]) => (
          <Card key={label}>
            <CardContent className="py-4">
              <div className="text-xs text-ds-muted uppercase">{label}</div>
              <div className="aui-num mt-1 text-2xl font-semibold text-ds-foreground">
                {val ?? (brief ? 0 : "-")}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <section aria-label="Agent autonomy ladder" className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold tracking-wider text-ds-muted uppercase">
          Autonomy ladder (per agent &amp; action)
        </h2>
        {rollup.length === 0 ? (
          <Card>
            <CardContent className="py-6 text-sm text-ds-muted">
              No agent action history yet.
            </CardContent>
          </Card>
        ) : (
          <div className="flex flex-col gap-2">
            {rollup.map((row) => (
              <Card key={`${row.agentId}:${row.action}`} className="min-w-0 overflow-hidden">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="aui-mono break-all text-sm font-medium text-ds-foreground">
                      {row.action}
                    </span>
                    <span className="aui-num break-words text-xs text-ds-muted">
                      {row.agentName ?? row.agentId} · {row.totalActions} actions ·{" "}
                      {row.reviewedCount} reviewed
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <AutonomyLadderBadge
                      rung={row.verdict.nextRung}
                      {...(row.cleanRatePct !== null
                        ? { acceptanceRatePct: row.cleanRatePct }
                        : {})}
                    />
                    {row.verdict.reason === "eligible_for_graduation" ? (
                      <Badge tone="ok">Ready to promote in Controls</Badge>
                    ) : row.verdict.reason === "rollback_detected" ||
                      row.verdict.reason === "drift_threshold_exceeded" ? (
                      <Badge tone="warn">Review policy</Badge>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      <ExecutiveAwarenessList title="Notable human decisions" rows={rows} />
    </div>
  );
}
