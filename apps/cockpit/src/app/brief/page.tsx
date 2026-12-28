"use client";
import * as UI from "@archwayai/ui/ui";
import { TableName } from "../../components/table-name";
import { downloadFeedback } from "../../lib/exports";
import { useCallback } from "react";
import { PageActions } from "@archwayai/ui/frame";
import { Clock } from "lucide-react";
import Link from "next/link";
import { cockpitApi, type BriefResponse } from "../../lib/api";
import { humanizeReasonCode, humanizeStatus } from "../../lib/format";
import * as workspace from "../../components/workspace";
import { withOrgParam } from "../../lib/org-selection";
function formatDecisionSummary(d: BriefResponse["notableDecisions"][number]): string {
  const verdict =
    d.verdict === "approve"
      ? "Approved"
      : d.verdict === "decline"
        ? "Declined"
        : humanizeStatus(d.verdict);
  const reason = d.declineReason ? `, ${humanizeReasonCode(d.declineReason)}` : "";
  return `${verdict.toLowerCase()} “${workspace.words(d.action)} on ${d.target}”${reason}`;
}
const rung = {
  shadow: "Observe only",
  human_approved: "A person approves",
  policy_autonomous_capped: "Within limits",
  auto_demoted: "Stepped back",
};
export default function BriefPage() {
  const { org } = workspace.useWorkspace();
  const resource = workspace.useResource(useCallback(() => cockpitApi.getBrief(org.id), [org.id]));
  const { notice, retry } = workspace.usePageRead(resource);
  const brief = resource.data;
  const error = /^Could not load (the )?brief\.?$/i.test(resource.error)
    ? "Try again to see organization totals and recent decisions."
    : resource.error;
  const toolbar = (
    <PageActions>
      <UI.Button
        variant="secondary"
        onClick={() => {
          downloadFeedback(cockpitApi.feedbackExportUrl(org.id));
        }}
      >
        Export feedback
      </UI.Button>
    </PageActions>
  );
  if (!brief)
    return resource.error ? (
      <>
        {toolbar}
        {notice}
        <workspace.LoadFailure
          resource={{ ...resource, error, refresh: retry }}
          title="Could not load the Brief"
        />
      </>
    ) : (
      <div className="stack">
        {notice}
        <UI.MetricStrip
          className="max-sm:grid-cols-2 max-sm:[&>*:last-child]:col-span-2"
          label="Organization totals"
          items={["Succeeded", "Logged", "Waiting", "Policy alerts", "Good calls"].map((label) => ({
            label,
            value: "···",
          }))}
        />
        <workspace.Load resource={resource} />
      </div>
    );
  const rows = brief.notableDecisions.map((d) => ({
    id: d.id,
    timeLabel: workspace.date(d.createdAt),
    actorLabel: /^(usr_|console:)/.test(d.actorLabel) ? "A person" : d.actorLabel,
    channel: d.channel === "slack" ? "Slack" : "Action Ledger",
    summary: formatDecisionSummary(d),
    inspectHref: withOrgParam("/requests?action=" + encodeURIComponent(d.actionId), org.id),
  }));
  return (
    <div className="stack" data-read-only="true">
      {toolbar}
      {notice}
      <UI.MetricStrip
        className="max-sm:grid-cols-2 max-sm:[&>*:last-child]:col-span-2"
        label="Organization totals"
        items={[
          { label: "Succeeded", value: brief.counts["succeeded"] ?? 0 },
          { label: "Logged", value: brief.counts["recorded"] ?? 0 },
          { label: "Waiting", value: brief.counts["pending_approval"] ?? 0 },
          { label: "Policy alerts", value: brief.policyViolations ?? "-" },
          {
            label: "Good calls",
            value: brief.feedbackCounts ? (brief.feedbackCounts["reinforce"] ?? 0) : "-",
            caption: brief.feedbackCounts && (
              <span className="text-[0.8125rem] leading-[1.125rem] text-ds-dim [[data-ds-mode=light]_&]:text-[#78716c]">
                {brief.feedbackCounts["correct"] ?? 0} marked needs change
              </span>
            ),
          },
        ]}
      />
      <h2 className="max-sm:text-sm! max-sm:font-medium!">Could an agent do more on its own?</h2>
      {!brief.autonomyRollup ? (
        <p>Agent reviews unavailable.</p>
      ) : !brief.autonomyRollup.length ? (
        <UI.EmptyState
          className="max-sm:min-h-0! max-sm:py-3!"
          icon={<Clock />}
          title="No agent work yet"
          description="Reviews will appear after work is recorded."
        />
      ) : (
        <UI.DataTable
          label="Agent reviews"
          rows={brief.autonomyRollup ?? []}
          rowId={(r) => JSON.stringify([r.agentId, r.action])}
          columns={[
            {
              id: "work",
              label: "Kind of work",
              cell: (r) => workspace.words(r.action),
              phone: "primary",
            },
            {
              id: "agent",
              label: "Agent",
              cell: (r) => (
                <>
                  <TableName>{workspace.agentLabel(r, brief.autonomyRollup ?? [])}</TableName>
                  <span className="compact">
                    {" "}
                    · {r.totalActions} {r.totalActions === 1 ? "action" : "actions"} ·{" "}
                    {r.reviewedCount} {r.reviewedCount === 1 ? "review signal" : "review signals"} ·{" "}
                    {rung[r.currentRung]}
                  </span>
                </>
              ),
              phone: "secondary",
            },
            { id: "times", label: "Times", cell: (r) => r.totalActions },
            { id: "reviewed", label: "Review signals", cell: (r) => r.reviewedCount },
            {
              id: "clean",
              label: "Good",
              cell: (r) => (r.cleanRatePct === null ? "-" : r.cleanRatePct + "%"),
              phone: "value",
            },
            { id: "now", label: "Now", cell: (r) => rung[r.currentRung] },
            {
              id: "next",
              label: "Next step",
              phone: "state",
              cell: (r) =>
                r.verdict.reason === "stay" ? (
                  "-"
                ) : (
                  <UI.Badge tone={r.verdict.reason === "eligible_for_graduation" ? "idle" : "warn"}>
                    {r.verdict.reason === "eligible_for_graduation"
                      ? "Review for promotion"
                      : "Check the rule"}
                  </UI.Badge>
                ),
              detail: (r) =>
                r.verdict.nextRung !== r.currentRung ? rung[r.verdict.nextRung] : null,
            },
          ]}
        />
      )}
      {brief.autonomyRollup?.length ? (
        <small>Good: approvals and good calls out of all reviews. "Not now" does not count.</small>
      ) : null}
      <UI.Card>
        <UI.CardHeader>
          <UI.CardTitle>Recent decisions by people</UI.CardTitle>
        </UI.CardHeader>
        {rows.length ? (
          rows.map((row) => (
            <div
              className="flex items-center gap-3 [&+div]:border-t border-ds-line px-4 py-3"
              key={row.id}
            >
              <div className="flex-1 sm:flex sm:items-center sm:justify-between">
                <div>
                  {row.actorLabel} {row.summary}
                  <div className="text-[0.8125rem] text-ds-dim">
                    In {row.channel}
                    <span className="sm:hidden"> · {row.timeLabel}</span>
                  </div>
                </div>
                <time className="hidden text-[0.8125rem] text-ds-dim sm:block">
                  {row.timeLabel}
                </time>
              </div>
              <Link
                className="rounded-md border border-ds-line px-3 py-1.5 text-[0.8125rem] font-medium"
                href={row.inspectHref}
              >
                Inspect
              </Link>
            </div>
          ))
        ) : (
          <p className="text-[0.8125rem] text-ds-muted sm:text-ds-dim px-4 py-3">
            No decisions yet.
          </p>
        )}
      </UI.Card>
    </div>
  );
}
