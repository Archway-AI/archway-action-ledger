"use client";
import * as UI from "@archwayai/ui/ui";
import { ListFilter } from "../../components/list-filter";
import { TableName } from "../../components/table-name";
import { useWriteLock } from "../../lib/use-write-lock";
import { failure } from "../../lib/api";
import { Panel } from "../../components/panel";
import { Clock, Search } from "lucide-react";
import Link from "next/link";
import { withOrgParam } from "../../lib/org-selection";
import { useState, useCallback } from "react";
import { EvidenceThumb } from "@archwayai/ui/decision";
import {
  cockpitApi,
  type CockpitFeedbackReasonCode,
  type CockpitFeedbackSignal,
  type CockpitAction,
} from "../../lib/api";
import * as fmt from "../../lib/format";
import { extractSafeEvidence, safeTraceUrl } from "../../lib/impact-preview";
import * as workspace from "../../components/workspace";
type ActivityFilter = keyof typeof filters;

const REASON_CHIPS: readonly CockpitFeedbackReasonCode[] = [
  "great_judgment",
  "outcome_confirmed",
  "missing_business_rule",
  "wrong_judgment",
  "wrong_tone_or_creative",
  "bad_or_stale_data",
  "timing_only",
];
const filters = {
  all: "All",
  agents: "Agents",
  people: "People",
  agent_reported: "Seen only",
  policy_auto: "Allowed on its own",
  warrant_governed: "Asked first",
  violations: "Alerts",
};
const options = (Object.keys(filters) as ActivityFilter[]).map((value) => ({
  value,
  label: filters[value],
}));
const primary = options.filter(({ value }) =>
  ["all", "agents", "people", "violations"].includes(value),
);
const more = options.filter((option) => !primary.includes(option));
const signals: CockpitFeedbackSignal[] = ["reinforce", "direct", "correct"];
function state(a: CockpitAction) {
  return a.status === "recorded" && a.outcome?.status ? a.outcome.status : fmt.actionStatus(a);
}
function activityState(a: CockpitAction, badge = false) {
  const status = state(a);
  if (fmt.reported(a)) return workspace.violationBadge(a.outcome?.status);
  const text =
    status === "executing"
      ? "Working"
      : status === "succeeded"
        ? "Done"
        : fmt.humanizeStatus(status);
  if (!badge) return text;
  return (
    <UI.Badge tone={status === "denied" ? "bad" : fmt.statusBadgeTone(status)}>{text}</UI.Badge>
  );
}
function activityTime({ createdAt: iso, status }: CockpitAction) {
  const created = new Date(iso);
  if (!Number.isFinite(created.getTime())) return "-";
  const minutes = Math.floor((Date.now() - created.getTime()) / 60000);
  if (minutes >= 0 && (status === "executing" || (status === "failed" && minutes < 1440)))
    return minutes < 60 ? minutes + " min ago" : Math.floor(minutes / 60) + " h ago";
  return created.toDateString() === new Date().toDateString()
    ? created.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : workspace.date(iso);
}

const groupOf = (a: CockpitAction) => {
  if (a.status === "executing") return "Working now";
  if (a.status === "failed") return "Failed";
  return a.status === "succeeded" ? "Completed" : "Other outcomes";
};
export default function ActivityPage() {
  const { org, requests } = workspace.useWorkspace();
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [q, setQ] = useState("");
  const [agent, setAgent] = workspace.useParam("agent");
  const [id, select, remember] = workspace.useRecordParam("action");
  const toast = UI.useToast();
  const queryFilter = filter === "agents" || filter === "people" ? "all" : filter;
  const feed = workspace.useResource(
    useCallback(async () => {
      const [actions, feedback] = await Promise.all([
        cockpitApi.listActions(org.id, {
          limit: 100,
          ...(queryFilter === "violations"
            ? { policyViolation: true }
            : queryFilter === "all"
              ? {}
              : { attestation: queryFilter }),
        }),
        cockpitApi.listFeedback(org.id, { limit: 200 }),
      ]);
      return { ...actions, ...feedback, filter: queryFilter };
    }, [queryFilter, org.id]),
    true,
  );
  const { notice, retry } = workspace.usePageRead(feed);
  const actions = feed.data?.actions ?? [];
  const known = agent ? actions.concat(requests.data?.actions ?? []) : [];
  const orgActions = known.filter((a) => a.orgId === org.id);
  const pinned = actions.find((a) => a.id === id);
  const detail = workspace.useResource(
    useCallback(
      () => (id ? cockpitApi.getAction(org.id, id) : Promise.resolve(null)),
      [org.id, id, pinned],
    ),
  );
  const loadedFilter = feed.data?.filter === queryFilter ? filter : feed.data?.filter;
  const actor = loadedFilter === "agents" ? "agent" : loadedFilter === "people" ? "human" : null;
  const needReceipts = !!actor || feed.data?.actions.some((a) => a.status === "succeeded");
  const recent = workspace.useResource(
    useCallback(async () => {
      if (!needReceipts) return [];
      // A summary read gives the head without verifying the entire receipt chain.
      const { verification } = await cockpitApi.listReceipts(org.id, { limit: 1 });
      if (!verification.headSeq) return [];
      const limit = 200;
      const page = await cockpitApi.listReceipts(org.id, {
        limit,
        afterSeq: Math.max(0, verification.headSeq - limit),
      });
      return page.receipts;
    }, [org.id, feed.data, needReceipts]),
  );
  const action = pinned ?? (detail.data?.action.id === id ? detail.data.action : null);
  const receipt = detail.data?.receipts?.findLast((r) => r.actionId === id);
  const history = recent.data ?? [];
  const events = receipt ? [receipt, ...history] : history;
  const completed = new Map(
    events
      .filter((r) => r.orgId === org.id && r.verb === "action.succeeded")
      .map((r) => [r.actionId, r]),
  );
  const today = new Date().toDateString();
  function doneToday(a: CockpitAction) {
    const proof = completed.get(a.id);
    if (!proof || proof.payloadSha256 !== a.payloadSha256) return false;
    return new Date(proof.createdAt).toDateString() === today;
  }
  const loading = !feed.data && !feed.error;
  const filtered = !!(q || agent || (loadedFilter ?? filter) !== "all");
  const involved = new Set(
    recent.data?.filter((r) => r.orgId === org.id && r.actorType === actor).map((r) => r.actionId),
  );
  const outside =
    actor && [...involved].some((actionId) => actionId && !actions.some((a) => a.id === actionId));
  const rows = actions.filter((a) => {
    const { agentId, agentName, target } = a;
    return (
      (!actor || involved.has(a.id)) &&
      (!agent || agentId === agent) &&
      workspace.matches(q, workspace.label(a), target, a.action, agentName, agentId, state(a))
    );
  });
  const feedback = (a: CockpitAction) =>
    fmt
      .summarizeFeedback(feed.data?.feedback.filter((f) => f.actionId === a.id) ?? [])
      .map((f) => f.label + (f.count > 1 ? " × " + f.count : ""))
      .join(", ");
  const selectedFilter = feed.error && loadedFilter ? loadedFilter : filter;
  const [moreOpen, setMoreOpen] = useState(false);
  function changeFilter(v: ActivityFilter) {
    setMoreOpen(false);
    if (v === filter && feed.error) void feed.refresh();
    else setFilter(v);
    setExpanded(false);
  }
  const chips = { label: "Activity", value: selectedFilter, onValueChange: changeFilter };
  function review(a: CockpitAction) {
    if (a.id !== id) workspace.requestLeave(() => select(a.id));
  }
  return (
    <div className="stack" onClickCapture={remember}>
      {notice}
      {action && !pinned && feed.data && (
        <UI.Button
          className="justify-self-start"
          onClick={() => workspace.requestLeave(() => select(""))}
        >
          Back to activity
        </UI.Button>
      )}
      <ListFilter
        label="Search activity"
        selectedLabel={workspace.agentName(agent, orgActions)}
        query={q}
        onSearch={setQ}
        menu={{
          label: "Agent",
          options: workspace.agentOptions(actions, actions),
          value: agent,
          onValueChange: setAgent,
        }}
      >
        <div className="max-w-80 sm:hidden">
          <UI.FilterChips {...chips} options={options} className="flex-wrap gap-y-2" />
        </div>
        <div className="hidden sm:flex gap-2 items-center">
          <UI.FilterChips {...chips} options={primary} />
          <UI.Popover open={moreOpen} onOpenChange={setMoreOpen}>
            <UI.PopoverTrigger asChild>
              <UI.Button size="sm" variant="ghost" className="font-normal text-ds-muted">
                {more.find((option) => option.value === selectedFilter)?.label ?? "More"}
              </UI.Button>
            </UI.PopoverTrigger>
            <UI.PopoverContent aria-label="How" className="p-2">
              <UI.FilterChips {...chips} label="How" options={more} />
            </UI.PopoverContent>
          </UI.Popover>
        </div>
      </ListFilter>
      {agent && !actor && feed.data && <small>Matches in this view’s latest 100 actions.</small>}
      {!feed.error && feed.data && feed.data.filter && feed.data.filter !== queryFilter && (
        <p role="status">Showing the last loaded view · {filters[feed.data.filter]}</p>
      )}

      {feed.error &&
        (feed.data ? (
          <workspace.RefreshNotice
            resource={feed}
            title="Could not refresh activity"
            detail="Showing the last loaded actions and feedback."
          />
        ) : (
          <workspace.LoadFailure
            resource={{ ...feed, refresh: retry }}
            title="Could not load activity"
            className="md:pt-9"
          />
        ))}

      {recent.error && (
        <workspace.RefreshNotice
          resource={recent}
          title="Could not load activity receipts"
          detail="Open an action to review its details."
        />
      )}
      {id &&
        !pinned &&
        (detail.error ? (
          <workspace.Notice
            muted={detail.issue === "slow"}
            action={
              <div className="flex flex-wrap justify-end gap-2 max-sm:basis-full">
                <UI.Button size="sm" onClick={() => select("")}>
                  Back to activity
                </UI.Button>
                <UI.Button size="sm" onClick={detail.refresh}>
                  Try again
                </UI.Button>
              </div>
            }
          >
            <strong>
              {detail.issue === "slow" ? "Still loading" : "Could not load this action"}
            </strong>{" "}
            {detail.issue === "missing" ? "Action not found." : detail.error}
          </workspace.Notice>
        ) : (
          !action && <workspace.Load resource={detail} />
        ))}
      {actor && (
        <small role="status">
          Of the latest 100 actions, only those with {actor} activity among the latest 200 receipts
          appear here. The listed agent proposed the action.
          {outside && ` Some ${actor} activity relates to actions outside this list.`}
          {!recent.data && !recent.error && " Loading receipts."}
        </small>
      )}
      {feed.data && (!actor || recent.data) && !rows.length && (
        <UI.EmptyState
          className="md:pt-9"
          icon={filtered ? <Search /> : <Clock />}
          title={filtered ? "No matches in loaded actions" : "No activity yet"}
          description={
            filtered
              ? "Try another search or clear the filters."
              : "Actions will appear here when agents report work."
          }
          secondaryLabel={filtered ? "Clear search and filters" : undefined}
          onSecondary={() => {
            setQ("");
            if (agent) setAgent("");
            setFilter("all");
          }}
        />
      )}
      {(loading || rows.length > 0) && (
        <div data-slot="data-table" className={loading ? undefined : "activity-groups"}>
          {loading && (
            <span role="status" className="sr-only">
              Loading activity
            </span>
          )}
          <table aria-busy={loading} aria-label="Activity" className="aui-table">
            <thead>
              <tr>
                <th style={{ width: "17%" }}>Agent</th>
                <th style={{ width: "32%" }}>Work</th>
                <th data-compact-hidden="">Store</th>
                <th>State</th>
                <th>Created</th>
                <th className="aui-table__actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {loading && (
              <tbody aria-hidden="true">
                {Array.from({ length: 6 }, (_, index) => (
                  <tr key={index}>
                    <td data-phone="secondary">
                      <div className="h-3 w-2/3 rounded-sm bg-ds-line" />
                    </td>
                    <td data-phone="primary">
                      <div className="h-3 w-3/4 rounded-sm bg-ds-line" />
                      <div className="mt-1 h-2 w-1/2 rounded-sm bg-ds-line" />
                    </td>
                    <td data-compact-hidden="">
                      <div className="h-3 w-16 rounded-sm bg-ds-line" />
                    </td>
                    <td data-phone="state">
                      <div className="h-3 w-14 rounded-sm bg-ds-line" />
                    </td>
                    <td data-phone="value">
                      <div className="h-3 w-10 rounded-sm bg-ds-line" />
                    </td>
                    <td data-phone="actions">
                      <div className="ml-auto h-3 w-14 rounded-sm bg-ds-line" />
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
            {["Working now", "Failed", "Completed", "Other outcomes"].map((group) => {
              const items = rows.filter((a) => groupOf(a) === group);
              if (!items.length) return null;
              const preview = group === "Completed" && !expanded && items.length > 3;
              const heading =
                group === "Completed" && items.every(doneToday)
                  ? "Done today"
                  : feed.data?.filter === "violations" && group === "Other outcomes"
                    ? "Alerts"
                    : group;
              return (
                <tbody key={group}>
                  <tr className="activity-heading">
                    <th scope="rowgroup" colSpan={5}>
                      <h2>
                        {heading}{" "}
                        <span className="text-[0.8125rem] text-ds-dim font-normal">
                          {items.length}
                        </span>
                      </h2>
                    </th>
                    <td data-compact-hidden="" />
                  </tr>
                  {(preview ? items.slice(0, 3) : items).map((a) => {
                    // The feed is newest first and capped across all actions.
                    const latest = feed.data?.feedback.find((entry) => entry.actionId === a.id);
                    const rowReceipt = a.status === "succeeded" ? completed.get(a.id) : undefined;
                    const store =
                      typeof a.input["storeName"] === "string" ? a.input["storeName"] : null;
                    return (
                      <tr key={a.id} aria-current={a.id === id || undefined}>
                        <td data-phone="secondary">
                          <TableName agent>{workspace.agentLabel(a, actions)}</TableName>
                          {store && <span className="compact"> · {store}</span>}
                        </td>
                        <td data-phone="primary">
                          <button
                            data-slot="table-open"
                            aria-label={"Open " + workspace.label(a)}
                            onClick={() => review(a)}
                          >
                            {workspace.label(a)}
                          </button>
                          <div className="aui-table__detail">
                            {fmt.actionStatus(a) === "denied"
                              ? [fmt.alertDescription(a), a.target, a.outcome?.summary]
                                  .filter(Boolean)
                                  .join(" · ")
                              : a.policyViolation
                                ? fmt.alertDescription(a)
                                : a.outcome?.summary || a.target}
                          </div>
                        </td>
                        <td data-compact-hidden="">{store || "-"}</td>
                        <td data-phone="state">{activityState(a, true)}</td>
                        <td data-phone="value">
                          <time title={workspace.date(a.createdAt)} dateTime={a.createdAt}>
                            <span className="compact">Created </span>
                            {activityTime(a)}
                          </time>
                        </td>
                        <td data-phone="actions" data-align="right">
                          {latest && (
                            <span className="activity-feedback text-ds-dim">
                              <span>
                                {fmt.humanizeFeedbackSignal(latest.signal)}
                                {latest.reasonCode && " · "}
                              </span>
                              {latest.reasonCode && (
                                <span>{fmt.humanizeReasonCode(latest.reasonCode)}</span>
                              )}
                            </span>
                          )}
                          {rowReceipt ? (
                            <Link
                              className="text-[0.8125rem] text-ds-muted font-medium"
                              href={withOrgParam("/ledger?receipt=" + rowReceipt.seq, org.id)}
                            >
                              Receipt
                            </Link>
                          ) : a.status === "succeeded" && !recent.data ? (
                            <span className="receipt-availability text-ds-muted">
                              {recent.error ? "Unavailable" : "Loading"}
                            </span>
                          ) : (
                            <UI.Button size="sm" disabled={a.id === id} onClick={() => review(a)}>
                              Review
                            </UI.Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {preview && (
                    <tr className="activity-heading">
                      <td colSpan={5}>
                        <button
                          className="text-[0.8125rem] text-ds-muted"
                          onClick={() => setExpanded(true)}
                        >
                          Show {items.length - 3} more
                        </button>
                      </td>
                      <td data-compact-hidden="" />
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      {!feed.error || feed.data ? (
        <small>Up to 100 recent actions · Up to 200 recent feedback entries.</small>
      ) : null}
      {action && (
        <Coach
          key={action.id}
          action={action}
          receipt={receipt?.seq ?? completed.get(action.id)?.seq}
          feedback={feedback(action)}
          close={() => select("")}
          saved={(s) => {
            select("");
            toast({ title: s, durationMs: 0 });
            void feed.refresh();
          }}
        />
      )}
    </div>
  );
}
function Coach({
  action: a,
  receipt,
  feedback,
  close,
  saved,
}: {
  action: CockpitAction;
  receipt: number | undefined;
  feedback: string;
  close: () => void;
  saved: (s: string) => void;
}) {
  const { org } = workspace.useWorkspace();
  const [signal, setSignal] = useState<CockpitFeedbackSignal>("direct");
  const [reason, setReason] = useState<CockpitFeedbackReasonCode>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = !!(note || reason || signal !== "direct");
  const leaveDialog = workspace.useGuard(dirty);
  const viewer = org.role === "viewer";
  const tooLong = note.trim().length > 1000;
  const readOnly = viewer || busy;
  function cancel() {
    if (!busy) workspace.requestLeave(close);
  }
  const evidence = extractSafeEvidence(a),
    trace = safeTraceUrl(a);
  const lock = useWriteLock();
  async function save() {
    if (!lock.acquire()) return;
    setBusy(true);
    try {
      const res = await cockpitApi.submitFeedback(org.id, a.id, {
        signal,
        ...(reason ? { reasonCode: reason } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      saved("Saved · " + fmt.humanizeFeedbackSignal(res.feedback.signal));
    } catch (e) {
      setError(failure(e, "save feedback"));
    } finally {
      lock.release();
      setBusy(false);
    }
  }
  return (
    <Panel
      phonePage
      title="Your view"
      onClose={cancel}
      footer={
        <>
          <UI.Button onClick={cancel} disabled={busy}>
            Cancel
          </UI.Button>
          <UI.Button variant="primary" disabled={readOnly || tooLong} onClick={save}>
            {busy ? "Saving" : "Save"}
            {a.status === "failed" && " feedback"}
          </UI.Button>
        </>
      }
    >
      <div className="stack feedback-form" data-unsaved={dirty}>
        {leaveDialog}
        <strong>{workspace.label(a)}</strong>
        <div className="text-ds-muted text-[0.8125rem]">
          <p>
            {a.agentName || a.agentId} · {workspace.date(a.createdAt)}
          </p>
          <p>
            {a.target}
            {!fmt.reported(a) && " · "}
            {activityState(a)}
          </p>
          <p>
            How ·{" "}
            {a.policyViolation ? "Alert" : a.attestation ? filters[a.attestation] : "Not known"}
          </p>
        </div>
        {[a.rationale, a.outcome?.summary].filter(Boolean).join(" ")}
        {a.policyReason && <p>{fmt.alertDescription(a)}</p>}
        {evidence && <EvidenceThumb {...evidence} className="h-16 w-24" />}
        {trace && (
          <a href={trace} target="_blank" rel="noreferrer">
            View trace
          </a>
        )}

        {viewer && (
          <small role="status">Only owners, administrators and approvers can save feedback.</small>
        )}
        {(!viewer || dirty) && (
          <fieldset className="stack feedback-form" disabled={readOnly} aria-label="Feedback">
            {viewer && <legend>Unsaved feedback</legend>}
            <UI.FilterChips
              label="Your view"
              value={signal}
              onValueChange={setSignal}
              options={signals.map((value) => ({
                value,
                label: value === "reinforce" ? "Good call" : fmt.humanizeFeedbackSignal(value),
              }))}
            />
            <h2>Reason, optional</h2>
            <UI.FilterChips
              label="Reason"
              className="gap-2! max-w-[20.75rem]"
              value={reason ?? ""}
              onValueChange={(v) => setReason(v === reason || !v ? undefined : v)}
              options={[
                { value: "" as const, label: "None" },
                ...REASON_CHIPS.map((value) => ({ value, label: fmt.humanizeReasonCode(value) })),
              ]}
            />
            <label>
              Note, optional
              <UI.Textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <small role={tooLong ? "alert" : undefined}>Up to 1,000 characters</small>
          </fieldset>
        )}
        {feedback && <small>Previous feedback · {feedback}</small>}
        {receipt && (
          <Link
            className={
              feedback
                ? "mt-2 underline text-[0.8125rem] text-ds-muted font-medium"
                : "underline text-[0.8125rem] text-ds-dim"
            }
            href={withOrgParam("/ledger?receipt=" + receipt, org.id)}
          >
            View receipt {receipt}
          </Link>
        )}
        {!busy && error && (
          <p role="alert" className="text-[0.8125rem]">
            {fmt.formatSentence(error)}
          </p>
        )}
        <UI.Disclosure summary="For developers">
          <Link
            className="underline"
            href={withOrgParam("/requests?action=" + encodeURIComponent(a.id), org.id)}
          >
            View request
          </Link>
          <pre>{JSON.stringify(a, null, 2)}</pre>
        </UI.Disclosure>
      </div>
    </Panel>
  );
}
