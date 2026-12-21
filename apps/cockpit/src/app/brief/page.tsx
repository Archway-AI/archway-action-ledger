"use client";

import { useCallback, useEffect, useState } from "react";
import { AutonomyLadderBadge, ExecutiveAwarenessList } from "@archwayai/ui/decision";
import { Badge, Card, CardContent } from "@archwayai/ui/ui";
import { cockpitApi, type BriefResponse } from "../../lib/api";
import { formatShortTimestamp, humanizeReasonCode, humanizeStatus } from "../../lib/format";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  withOrgParam,
  writeStoredOrgId,
} from "../../lib/org-selection";

function formatDecisionSummary(d: BriefResponse["notableDecisions"][number]): string {
  const verdict =
    d.verdict === "approve"
      ? "Approved"
      : d.verdict === "decline"
        ? "Declined"
        : humanizeStatus(d.verdict);
  const reason = d.declineReason ? `, ${humanizeReasonCode(d.declineReason).toLowerCase()}` : "";
  return `${verdict} ${d.action} on ${d.target}${reason}`;
}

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
      setError(err instanceof Error ? err.message : "Could not load brief");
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
    timeLabel: formatShortTimestamp(d.createdAt),
    actorLabel: `${d.actorLabel} via ${d.channel === "slack" ? "Slack" : "Cockpit"}`,
    summary: formatDecisionSummary(d),
    inspectHref: withOrgParam("/ledger", orgId),
  }));

  const rollup = brief?.autonomyRollup ?? [];
  const goodCount = brief?.feedbackCounts?.["reinforce"] ?? 0;
  const flaggedCount = brief?.feedbackCounts?.["correct"] ?? 0;

  return (
    <div className="flex flex-col gap-7" data-read-only="true">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Brief</h1>
          <p className="mt-0.5 text-sm text-ds-muted">
            Overview of agent activity, autonomy readiness, and recent decisions.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {orgId ? (
            <a
              href={cockpitApi.feedbackExportUrl(orgId)}
              download="action-ledger-feedback.jsonl"
              className="rounded-md border border-ds-line bg-ds-card px-3 py-1.5 text-xs font-medium text-ds-foreground transition-colors hover:bg-ds-subtle"
            >
              Export feedback JSONL
            </a>
          ) : null}
        </div>
      </div>

      {error ? <p className="text-sm text-ds-danger">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {(
          [
            ["Succeeded", brief?.counts["succeeded"], null],
            ["Observed", brief?.counts["recorded"], null],
            ["Waiting", brief?.counts["pending_approval"], null],
            ["Policy alerts", brief?.policyViolations, null],
            [
              "Good calls",
              brief ? goodCount : undefined,
              brief && flaggedCount > 0 ? `${flaggedCount} flagged` : null,
            ],
          ] as const
        ).map(([label, val, sublabel]) => (
          <Card key={label}>
            <CardContent className="py-4">
              <div className="text-xs font-medium text-ds-muted">{label}</div>
              <div className="aui-num mt-1 text-2xl font-semibold text-ds-foreground">
                {val ?? (brief ? 0 : "-")}
              </div>
              {sublabel ? (
                <div className="aui-num mt-0.5 text-xs text-ds-muted">{sublabel}</div>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      <section aria-label="Autonomy readiness" className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-ds-foreground">Autonomy readiness</h2>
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
                      {row.agentName ?? row.agentId} · {row.totalActions}{" "}
                      {row.totalActions === 1 ? "action" : "actions"} · {row.reviewedCount} reviewed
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
                      <Badge tone="ok">Ready to promote</Badge>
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

      {rows.length > 0 ? (
        <ExecutiveAwarenessList title="Recent human decisions" rows={rows} />
      ) : (
        <section aria-label="Recent human decisions" className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-ds-foreground">Recent human decisions</h2>
          <Card>
            <CardContent className="py-6 text-sm text-ds-muted">
              No human approvals or declines recorded yet.
            </CardContent>
          </Card>
        </section>
      )}
    </div>
  );
}
