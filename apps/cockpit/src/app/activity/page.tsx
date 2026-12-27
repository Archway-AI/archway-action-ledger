"use client";
import { ListFilter } from "../../components/list-filter";
import { TableName } from "../../components/table-name";
import { useWriteLock } from "../../lib/use-write-lock";
import { failure } from "../../lib/api";
import { Panel } from "../../components/panel";
import { EmptyState } from "@archwayai/ui/ui";
import { Clock, Search } from "lucide-react";
import Link from "next/link";
import { withOrgParam } from "../../lib/org-selection";
import { useState, useCallback } from "react";
import {
  useToast,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  FilterChips,
  Textarea,
  Badge,
  Disclosure,
} from "@archwayai/ui/ui";
import { EvidenceThumb } from "@archwayai/ui/decision";
import {
  cockpitApi,
  type CockpitFeedbackReasonCode,
  type CockpitFeedbackSignal,
  type CockpitAction,
} from "../../lib/api";
import * as fmt from "../../lib/format";
import { extractSafeEvidence, safeTraceUrl } from "../../lib/impact-preview";
import {
  date,
  label,
  violationBadge,
  matches,
  agentOptions,
  agentLabel,
  requestLeave,
  useGuard,
  useWorkspace,
  usePageRead,
  useResource,
  useRecordParam,
  LoadFailure,
  Load,
  Notice,
  RefreshNotice,
} from "../../components/workspace";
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
  agent_reported: "Seen only",
  policy_auto: "Allowed on its own",
  warrant_governed: "Asked first",
  violations: "Alerts",
};
const signals: CockpitFeedbackSignal[] = ["reinforce", "direct", "correct"];
function state(a: CockpitAction) {
  return a.status === "recorded" && a.outcome?.status ? a.outcome.status : fmt.actionStatus(a);
}
function activityState(a: CockpitAction, badge = false) {
  const status = state(a);
  if (fmt.reported(a)) return violationBadge(a.outcome?.status);
  const text =
    status === "executing"
      ? "Working"
      : status === "succeeded"
        ? "Done"
        : fmt.humanizeStatus(status);
  if (!badge) return text;
  return <Badge tone={status === "denied" ? "bad" : fmt.statusBadgeTone(status)}>{text}</Badge>;
}
function activityTime(iso: string) {
  const created = new Date(iso);
  if (!Number.isFinite(created.getTime())) return "-";
  return created.toDateString() === new Date().toDateString()
    ? created.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : date(iso);
}

const groupOf = (a: CockpitAction) => {
  if (a.status === "executing") return "Working now";
  if (a.status === "failed") return "Failed";
  return a.status === "succeeded" ? "Completed" : "Other outcomes";
};
export default function ActivityPage() {
  const { org } = useWorkspace();
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [q, setQ] = useState("");
  const [agent, setAgent] = useState("");
  const [id, select, remember] = useRecordParam("action");
  const toast = useToast();
  const feed = useResource(
    useCallback(async () => {
      const [actions, feedback] = await Promise.all([
        cockpitApi.listActions(org.id, {
          limit: 100,
          ...(filter === "violations"
            ? { policyViolation: true }
            : filter === "all"
              ? {}
              : { attestation: filter }),
        }),
        cockpitApi.listFeedback(org.id, { limit: 200 }),
      ]);
      return { ...actions, ...feedback, filter };
    }, [filter, org.id]),
    true,
  );
  const { notice, retry } = usePageRead(feed);
  const actions = feed.data?.actions ?? [];
  const pinned = actions.find((a) => a.id === id);
  const detail = useResource(
    useCallback(
      () => (id ? cockpitApi.getAction(org.id, id) : Promise.resolve(null)),
      [org.id, id, pinned],
    ),
  );
  const recent = useResource(
    useCallback(async () => {
      if (!feed.data?.actions.some((a) => a.status === "succeeded")) return [];
      // A summary read gives the head without verifying the entire receipt chain.
      const { verification } = await cockpitApi.listReceipts(org.id, { limit: 1 });
      if (!verification.headSeq) return [];
      const limit = 200;
      const page = await cockpitApi.listReceipts(org.id, {
        limit,
        afterSeq: Math.max(0, verification.headSeq - limit),
      });
      return page.receipts;
    }, [org.id, feed.data]),
  );
  const completed = new Map(
    recent.data
      ?.filter((r) => r.orgId === org.id && r.verb === "action.succeeded")
      .map((r) => [r.actionId, r]),
  );
  const action = pinned ?? (detail.data?.action.id === id ? detail.data.action : null);
  const receipt = detail.data?.receipts?.findLast((r) => r.actionId === id);
  const loading = !feed.data && !feed.error;
  const filtered = !!(q || agent || (feed.data?.filter ?? filter) !== "all");
  const rows = actions.filter(
    (a) =>
      (!agent || a.agentId === agent) &&
      matches(q, label(a), a.target, a.action, a.agentName, a.agentId, state(a)),
  );
  const feedback = (a: CockpitAction) =>
    fmt
      .summarizeFeedback(feed.data?.feedback.filter((f) => f.actionId === a.id) ?? [])
      .map((f) => f.label + (f.count > 1 ? " × " + f.count : ""))
      .join(", ");
  const selectedFilter = feed.error && feed.data ? feed.data.filter : filter;
  const [moreOpen, setMoreOpen] = useState(false);
  function changeFilter(v: ActivityFilter) {
    setMoreOpen(false);
    if (v === filter && feed.error) void feed.refresh();
    else setFilter(v);
    setAgent("");
    setExpanded(false);
  }
  const chips = { value: selectedFilter, onValueChange: changeFilter };
  const option = (value: ActivityFilter) => ({ value, label: filters[value] });
  function review(a: CockpitAction) {
    if (a.id !== id) requestLeave(() => select(a.id));
  }
  return (
    <div className="stack" onClickCapture={remember}>
      {notice}
      {action && !pinned && feed.data && (
        <Button className="justify-self-start" onClick={() => requestLeave(() => select(""))}>
          Back to activity
        </Button>
      )}
      <ListFilter
        label="Search activity"
        query={q}
        onSearch={setQ}
        menu={{
          label: "Agent",
          options: agentOptions(actions, actions),
          value: agent,
          onValueChange: setAgent,
        }}
      >
        <div className="max-w-80 sm:hidden">
          <FilterChips<ActivityFilter>
            label="Activity"
            {...chips}
            options={(Object.keys(filters) as ActivityFilter[]).map(option)}
            className="flex-wrap gap-y-2"
          />
        </div>
        <div className="hidden sm:flex gap-2 items-center">
          <FilterChips<ActivityFilter>
            label="Activity"
            {...chips}
            options={[option("all"), option("violations")]}
          />
          <Popover open={moreOpen} onOpenChange={setMoreOpen}>
            <PopoverTrigger asChild>
              <Button size="sm" variant="ghost" className="font-normal text-ds-muted">
                {selectedFilter === "all" || selectedFilter === "violations"
                  ? "More"
                  : filters[selectedFilter]}
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="How" className="p-2">
              <FilterChips<ActivityFilter>
                label="How"
                {...chips}
                options={(["agent_reported", "policy_auto", "warrant_governed"] as const).map(
                  option,
                )}
              />
            </PopoverContent>
          </Popover>
        </div>
      </ListFilter>
      {!feed.error && feed.data && feed.data.filter && feed.data.filter !== filter && (
        <p role="status">Showing the last loaded view · {filters[feed.data.filter]}</p>
      )}

      {feed.error &&
        (feed.data ? (
          <RefreshNotice
            resource={feed}
            title="Could not refresh activity"
            detail="Showing the last loaded actions and feedback."
          />
        ) : (
          <LoadFailure
            resource={{ ...feed, refresh: retry }}
            title="Could not load activity"
            className="md:pt-9"
          />
        ))}

      {recent.error && (
        <RefreshNotice
          resource={recent}
          title="Could not load activity receipts"
          detail="Open an action to review its details."
        />
      )}
      {id &&
        !pinned &&
        (detail.error ? (
          <Notice
            action={
              <div className="flex flex-wrap justify-end gap-2 max-sm:basis-full">
                <Button size="sm" onClick={() => select("")}>
                  Back to activity
                </Button>
                <Button size="sm" onClick={detail.refresh}>
                  Try again
                </Button>
              </div>
            }
          >
            <strong>
              {detail.issue === "slow" ? "Still loading" : "Could not load this action"}
            </strong>{" "}
            {detail.issue === "missing" ? "Action not found." : detail.error}
          </Notice>
        ) : (
          !action && <Load resource={detail} />
        ))}
      {feed.data && !rows.length && (
        <EmptyState
          className="md:pt-9"
          icon={filtered ? <Search /> : <Clock />}
          title={filtered ? "No matching activity" : "No activity yet"}
          description={
            filtered
              ? "Check the spelling or remove a filter."
              : "Actions will appear here when agents report work."
          }
          secondaryLabel={filtered ? "Clear search" : undefined}
          onSecondary={() => {
            setQ("");
            setAgent("");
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
                <th>Time</th>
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
                group === "Completed" &&
                items.every(
                  (a) =>
                    new Date(completed.get(a.id)?.createdAt ?? a.createdAt).toDateString() ===
                    new Date().toDateString(),
                )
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
                    const rowReceipt =
                      a.status === "succeeded"
                        ? (completed.get(a.id) ??
                          (a.id === receipt?.actionId && receipt.verb === "action.succeeded"
                            ? receipt
                            : undefined))
                        : undefined;
                    const store =
                      typeof a.input["storeName"] === "string" ? a.input["storeName"] : null;
                    return (
                      <tr key={a.id} aria-current={a.id === id || undefined}>
                        <td data-phone="secondary">
                          <TableName>{agentLabel(a, actions)}</TableName>
                          {store && <span className="compact"> · {store}</span>}
                        </td>
                        <td data-phone="primary">
                          <button
                            data-slot="table-open"
                            aria-label={"Open " + label(a)}
                            onClick={() => review(a)}
                          >
                            {label(a)}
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
                          <time title={date(a.createdAt)} dateTime={a.createdAt}>
                            {activityTime(a.createdAt)}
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
                            <span className="text-ds-muted">
                              {recent.error ? "Unavailable" : "Loading"}
                            </span>
                          ) : (
                            <Button size="sm" disabled={a.id === id} onClick={() => review(a)}>
                              Review
                            </Button>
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
        <small>The last 100 actions that match · Up to 200 recent feedback entries.</small>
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
  const { org } = useWorkspace();
  const [signal, setSignal] = useState<CockpitFeedbackSignal>("direct");
  const [reason, setReason] = useState<CockpitFeedbackReasonCode>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = !!(note || reason || signal !== "direct");
  const leaveDialog = useGuard(dirty);
  function cancel() {
    if (!busy) requestLeave(close);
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
          <Button onClick={cancel}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy || org.role === "viewer" || note.trim().length > 1000}
            onClick={save}
          >
            {busy ? "Saving" : "Save"}
          </Button>
        </>
      }
    >
      <div className="stack feedback-form" data-unsaved={dirty}>
        {leaveDialog}
        <strong>{label(a)}</strong>
        <div className="text-ds-muted text-[0.8125rem]">
          <p>
            {a.agentName || a.agentId} · {date(a.createdAt)}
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
        {a.rationale}
        {a.outcome?.summary}
        {a.policyReason && <p>{fmt.alertDescription(a)}</p>}
        {evidence && <EvidenceThumb {...evidence} className="h-16 w-24" />}
        {trace && (
          <a href={trace} target="_blank" rel="noreferrer">
            View trace
          </a>
        )}

        <FilterChips
          label="Your view"
          value={signal}
          onValueChange={setSignal}
          options={signals.map((value) => ({
            value,
            label: value === "reinforce" ? "Good call" : fmt.humanizeFeedbackSignal(value),
          }))}
        />
        <h2>Reason, optional</h2>
        <FilterChips
          label="Reason"
          value={reason ?? ""}
          onValueChange={(v) => setReason(v === reason || !v ? undefined : v)}
          options={[
            { value: "" as const, label: "None" },
            ...REASON_CHIPS.map((value) => ({ value, label: fmt.humanizeReasonCode(value) })),
          ]}
        />
        <label>
          Note, optional
          <Textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <small role={note.trim().length > 1000 ? "alert" : undefined}>Up to 1,000 characters</small>
        {feedback && <small>Previous feedback · {feedback}</small>}
        {receipt && (
          <Link
            className={
              feedback
                ? "underline text-[0.8125rem] text-ds-muted font-medium"
                : "underline text-[0.8125rem] text-ds-dim"
            }
            href={withOrgParam("/ledger?receipt=" + receipt, org.id)}
          >
            View receipt {receipt}
          </Link>
        )}
        {org.role === "viewer" && (
          <small>
            You can view this feedback. Only owners, administrators and approvers can save it.
          </small>
        )}
        {error && (
          <p role="alert" className="text-[0.8125rem]">
            {fmt.formatSentence(error)}
          </p>
        )}
        <Disclosure summary="For developers">
          <Link
            className="underline"
            href={withOrgParam("/requests?action=" + encodeURIComponent(a.id), org.id)}
          >
            View request
          </Link>
          <pre>{JSON.stringify(a, null, 2)}</pre>
        </Disclosure>
      </div>
    </Panel>
  );
}
