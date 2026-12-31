"use client";
import { ListFilter } from "../../components/list-filter";
import { TableName } from "../../components/table-name";
import { matchingPolicyRule } from "../../../../../packages/core/src/policy";
import { Panel, usePhoneLayout } from "../../components/panel";
import { Eye, TriangleAlert, Search } from "lucide-react";
import { useState, useEffect, useCallback } from "react";
import { PageActions } from "@archwayai/ui/frame";
import {
  DECLINE_REASON_OPTIONS,
  EvidenceThumb,
  ImpactPreview,
  type DeclineReasonCode,
} from "@archwayai/ui/decision";
import {
  EmptyState,
  RadioGroup,
  Textarea,
  Toast,
  Button,
  Facts,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  DataTable,
  Badge,
  Disclosure,
  Input,
} from "@archwayai/ui/ui";
import {
  ApiError,
  failure,
  ACTION_LEDGER_URL,
  cockpitApi,
  type CockpitAction,
  type CockpitReceipt,
} from "../../lib/api";
import * as fmt from "../../lib/format";
import {
  projectDecisionCard,
  safeTraceUrl,
  extractSafeEvidence,
  amount,
} from "../../lib/impact-preview";
import { withOrgParam } from "../../lib/org-selection";
import * as workspace from "../../components/workspace";
import Link from "next/link";
import { useWriteLock } from "../../lib/use-write-lock";
import { conflictText, decision, type Conflict } from "./decision";
import { ConflictNotice } from "./conflict-notice";
import { RouteButton } from "../../components/route-button";

function recipient(a: CockpitAction) {
  const customer = a.input["customerName"];
  return typeof customer === "string" && customer.trim() ? customer : a.target;
}
function RequestEvidence({ a }: { a: CockpitAction }) {
  const evidence = extractSafeEvidence(a);
  if (!evidence) return null;
  if (evidence.mode !== "inline")
    return (
      <p className="flex items-center gap-2 rounded-lg border border-ds-line bg-ds-selected p-4">
        <Eye size={16} aria-hidden />
        {evidence.mode === "blur_with_details_link"
          ? "Preview blurred"
          : "Evidence hidden on this surface."}
      </p>
    );
  return (
    <div>
      <p className="mb-2 text-[0.8125rem] text-ds-dim">
        {typeof a.input["customerName"] === "string" ? "Photos from " + recipient(a) : "Evidence"}
      </p>
      <EvidenceThumb {...evidence} className="h-24 w-32" />
    </div>
  );
}
function QueueCount({ text, showMore }: { text: string; showMore?: () => void }) {
  return (
    <div className="table-count flex items-center justify-between text-ds-muted text-[0.8125rem] px-4">
      <span>{text}</span>
      {showMore && (
        <Button size="sm" onClick={showMore}>
          Show more
        </Button>
      )}
    </div>
  );
}
function waiting(iso: string) {
  if (!Number.isFinite(Date.parse(iso))) return "-";
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min";
}
export default function RequestsPage() {
  const { org, requests, user } = workspace.useWorkspace();
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [id, select, remember] = workspace.useRecordParam("action");
  const [toast, notify] = useState("");
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => notify(""), 6000);
      return () => clearTimeout(timer);
    }
  }, [toast]);
  const [live, setLive] = useState(false);
  const { notice, retry } = workspace.usePageRead(requests);
  const load = requests.refresh;
  useEffect(() => {
    const sync = () => {
      if (location.hash.startsWith("#details-")) select(location.hash.slice(9));
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const orgId = org.id;
  useEffect(() => {
    let es: EventSource | null = null;
    let sseDisabled = typeof EventSource === "undefined";

    const closeStream = () => {
      if (!es) return;
      es.close();
      es = null;
      setLive(false);
    };

    const openStream = () => {
      if (sseDisabled || es || document.visibilityState !== "visible") return;
      const stream = new EventSource(
        `${ACTION_LEDGER_URL}/v1/orgs/${encodeURIComponent(orgId)}/events`,
        { withCredentials: true },
      );
      stream.addEventListener("open", () => setLive(true));
      stream.addEventListener("message", (evt: MessageEvent) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as { type?: string };
          if (parsed.type && parsed.type !== "connected") {
            void load();
          }
        } catch {}
      });
      stream.addEventListener("error", () => {
        setLive(false);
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
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      closeStream();
    };
  }, [orgId, load]);
  const actions = requests.data?.actions ?? [];
  const pending = actions.filter((a) => a.status === "pending_approval");
  const [expanded, expand] = useState({ pending: false, alerts: false, unknown: false });
  const [query, search] = useState("");
  const [agent, filter] = useState("");
  const visible = pending.filter(
    (a) =>
      (!agent || a.agentId === agent) &&
      workspace.matches(
        query,
        workspace.label(a),
        a.target,
        a.action,
        a.agentName,
        a.agentId,
        amount(a),
        a.input["storeName"],
        a.input["customerName"],
      ),
  );
  const unknown = actions.filter((a) => a.status === "outcome_unknown");
  const alerts = actions.filter((a) => a.policyViolation);
  const previewPending = requests.data?.pendingFull && !query && !agent && !expanded.pending;
  function openRequest(a: CockpitAction) {
    if (a.id !== id) workspace.requestLeave(() => select(a.id));
  }
  function attentionTable(kind: "alerts" | "unknown") {
    const isAlert = kind === "alerts";
    const rows = isAlert ? alerts : unknown;
    const full = isAlert ? requests.data?.alertsFull : requests.data?.unknownFull;
    const preview = full && !expanded[kind];
    const title = isAlert ? "Alerts" : "Did this happen?";
    return (
      <>
        {rows.length > 0 && (
          <>
            <h2>{title}</h2>
            <DataTable
              label={isAlert ? "Alerts" : "Unknown results"}
              rows={preview ? rows.slice(0, 1) : rows}
              rowId={(a) => a.id}
              columns={[
                {
                  id: "what",
                  label: "What",
                  cell: (a) => <span className="font-medium">{workspace.label(a)}</span>,
                  detail: (a) =>
                    isAlert ? (
                      <>
                        {fmt.reported(a)
                          ? workspace.violationBadge(a.outcome?.status)
                          : fmt.humanizeStatus(fmt.actionStatus(a)) + " at "}
                        {workspace.date(a.createdAt)}. {fmt.alertDescription(a)}
                      </>
                    ) : (
                      "No result reported. " +
                      (Number.isFinite(Date.parse(a.createdAt))
                        ? "Started at " + workspace.date(a.createdAt) + ". "
                        : "Start time not known. ") +
                      [a.target, amount(a)].filter(Boolean).join(" · ")
                    ),
                },
                {
                  id: "from",
                  label: "From",
                  cell: (a) => <TableName>{workspace.agentLabel(a, actions)}</TableName>,
                },
              ]}
              rowActions={(a) =>
                isAlert ? (
                  <RouteButton
                    href={withOrgParam("/activity?action=" + encodeURIComponent(a.id), org.id)}
                  >
                    See in Activity
                  </RouteButton>
                ) : (
                  <Button onClick={() => openRequest(a)}>Check result</Button>
                )
              }
            />
          </>
        )}
        {full && (isAlert || rows.length > 0) && (
          <QueueCount
            text={isAlert ? "100+ alerts" : "500+ to check"}
            showMore={preview ? () => expand({ ...expanded, [kind]: true }) : undefined}
          />
        )}
      </>
    );
  }
  const attentionOnly = !pending.length && (alerts.length > 0 || unknown.length > 0);
  const active = [...pending, ...unknown].find((a) => a.id === id);
  const conflict = conflicts.find((c) => c.action.id === id);
  const rereading = !!conflict?.reread;
  const needsRecord = !!id && (!active || rereading);
  const record = workspace.useResource(
    useCallback(async () => {
      if (!needsRecord) return null;
      const result = await cockpitApi.getAction(org.id, id);
      return { ...result, rereading };
    }, [org.id, id, needsRecord, rereading]),
  );
  const exact = record.data?.action.id === id ? record.data : undefined;
  const changed = conflict?.error?.code === "payload_digest_mismatch";
  const action =
    rereading && exact?.rereading
      ? exact.action
      : changed && active
        ? conflict.action
        : (active ?? exact?.action);
  const close = () => select("");
  function warning(value: Conflict, panel = false, pauseReason?: string) {
    if (value.dismissed) return null;
    return (
      <ConflictNotice
        conflict={value}
        panel={panel}
        pauseReason={pauseReason}
        record={record.data?.action.id === value.action.id ? record.data : undefined}
        user={user}
        dismiss={() =>
          setConflicts((items) => items.map((c) => (c === value ? { ...c, dismissed: true } : c)))
        }
      />
    );
  }
  const stale =
    !!conflict &&
    (((!rereading || !exact?.rereading || !!record.error) && (!conflict.error || changed)) ||
      (action?.payloadSha256 === conflict.action.payloadSha256 &&
        ["action_already_decided", "not_reconcilable", "payload_digest_mismatch"].includes(
          conflict.error?.code ?? "",
        )));
  function reread() {
    if (rereading) void record.refresh();
    else setConflicts((items) => items.map((c) => (c === conflict ? { ...c, reread: true } : c)));
  }
  const next = visible.find((a) => a.id !== id) ?? (!action ? pending[0] : undefined);
  function saved(status: string) {
    notify(status);
    close();
    void load();
  }
  if (action && !["pending_approval", "outcome_unknown"].includes(action.status) && exact)
    return (
      <>
        {notice}
        {conflict && warning(conflict)}
        <Decided a={action} receipts={exact.receipts} />
      </>
    );
  return (
    <div onClickCapture={remember} className={attentionOnly ? "stack attention-only" : "stack"}>
      {notice}
      {toast && (
        <div className="flex justify-center sm:fixed sm:inset-x-4 sm:bottom-5 sm:z-50">
          <Toast
            className="max-w-96 [&_.font-medium]:text-[0.8125rem] [&_.font-medium]:leading-[1.125rem] [&_.font-medium]:font-normal"
            title={toast}
          />
        </div>
      )}
      <PageActions>
        {(pending.length > 0 || (!requests.data && !requests.error)) && (
          <Button
            onClickCapture={remember}
            variant={action ? "secondary" : "primary"}
            disabled={!next}
            onClick={() => {
              if (next) workspace.requestLeave(() => select(next.id));
            }}
          >
            Review next
          </Button>
        )}
      </PageActions>
      {!id &&
        conflicts
          .filter((c) => !c.dismissed)
          .map((value) => (
            <workspace.Notice
              key={value.action.id}
              action={
                <Button size="sm" onClick={() => select(value.action.id)}>
                  Open request
                </Button>
              }
            >
              {value.error?.code === "payload_digest_mismatch" ? (
                <>
                  <strong>
                    {workspace.words(fmt.actionObject(value.action.action))} request changed
                  </strong>{" "}
                  Read the request again before you decide.
                </>
              ) : (
                <>
                  <strong>{workspace.label(value.action)}</strong> {conflictText(value)}
                </>
              )}
            </workspace.Notice>
          ))}
      {id && !action && conflict && warning(conflict)}

      {requests.error && requests.data && (
        <workspace.RefreshNotice
          resource={requests}
          title="Could not refresh requests"
          detail="Showing the last loaded requests."
        />
      )}
      {needsRecord &&
        (!action || record.error) &&
        (record.error ? (
          <workspace.Notice
            muted={record.issue === "slow"}
            action={
              <div className="flex flex-wrap justify-end gap-2 max-sm:basis-full">
                <Button size="sm" onClick={record.refresh}>
                  Try again
                </Button>
                <Button size="sm" onClick={close}>
                  Back to approvals
                </Button>
              </div>
            }
          >
            <strong>
              {record.issue === "slow" ? "Still loading" : "Could not load this request"}
            </strong>{" "}
            <span className="text-ds-muted">
              {record.issue === "missing"
                ? "Request not found. Check the address and organization."
                : record.error}
            </span>
          </workspace.Notice>
        ) : (
          <workspace.LoadingLine>Loading request</workspace.LoadingLine>
        ))}
      {(alerts.length > 0 || unknown.length > 0) && (
        <div className="attention-notice flex items-center gap-2 rounded-md border border-ds-line px-3 py-2">
          <TriangleAlert size={16} className="shrink-0 text-ds-warning" />
          <span className="grow">
            Needs a check ·{" "}
            {[
              unknown.length &&
                (requests.data?.unknownFull ? "500+" : unknown.length) +
                  " unconfirmed " +
                  (unknown.length === 1 ? "result" : "results"),
              alerts.length &&
                (requests.data?.alertsFull ? "100+" : alerts.length) +
                  (alerts.length === 1 ? " alert" : " alerts"),
            ]
              .filter(Boolean)
              .join(", ")}
          </span>
          <button
            className="shrink-0 underline text-[0.8125rem] font-medium text-ds-muted"
            onClick={() => document.getElementById("attention")?.focus()}
          >
            See below
          </button>
        </div>
      )}
      {(pending.length > 0 ||
        alerts.length > 0 ||
        unknown.length > 0 ||
        (!requests.error && !requests.data)) && (
        <ListFilter
          label="Search requests"
          query={query}
          onSearch={search}
          menu={{
            label: "From",
            value: agent,
            onValueChange: filter,
            options: workspace.agentOptions(pending, actions),
          }}
        />
      )}
      {!requests.data && requests.error ? (
        <EmptyState
          role="alert"
          icon={<TriangleAlert />}
          title={requests.issue === "slow" ? "Still loading" : "Approvals did not load"}
          description={
            requests.issue === "offline"
              ? "We could not load requests. Try again to review them."
              : requests.issue === "failed"
                ? "We could not load requests. " + requests.error
                : requests.error
          }
          primaryLabel="Try again"
          onPrimary={retry}
        />
      ) : pending.length && !visible.length ? (
        <EmptyState
          icon={<Search />}
          className="md:pt-[5.75rem]"
          title={query.trim() ? `No request matches “${query.trim()}”` : "No matching requests"}
          description="Search checks the requests loaded here."
          secondaryLabel="Clear search"
          onSecondary={() => {
            search("");
            filter("");
          }}
        />
      ) : requests.data && !pending.length ? (
        <EmptyState
          className={attentionOnly ? "py-4! min-h-0!" : undefined}
          title="No requests waiting"
          description="Requests that need your approval will appear here."
          primaryLabel={workspace.mayManage(org) ? "Create a key" : undefined}
          primaryHref={workspace.mayManage(org) ? withOrgParam("/agents?new=1", org.id) : undefined}
          secondaryLabel="See the rules"
          secondaryHref={withOrgParam("/rules", org.id)}
        />
      ) : (
        <DataTable
          label="Requests"
          loadingRows={4}
          rows={previewPending ? visible.slice(0, 4) : visible}
          rowId={(a) => a.id}
          rowLabel={workspace.label}
          currentId={id}
          onOpen={openRequest}
          state={
            !requests.data
              ? requests.error
                ? "failed"
                : "loading"
              : pending.length
                ? "ready"
                : "empty"
          }
          onRetry={load}
          message={requests.error || "Nothing waiting for approval."}
          columns={[
            {
              id: "request",
              label: "Request",
              width: "48%",
              cell: workspace.label,
              detail: (a) => [a.target, amount(a)].filter(Boolean).join(" · "),
              phone: "primary",
            },
            ...(!requests.data || pending.some((a) => typeof a.input["storeName"] === "string")
              ? [
                  {
                    id: "store",
                    label: "Store",
                    cell: (a: CockpitAction) =>
                      typeof a.input["storeName"] === "string" ? a.input["storeName"] : "-",
                  },
                ]
              : []),
            {
              id: "from",
              label: "From",
              cell: (a) => (
                <>
                  <TableName>{workspace.agentLabel(a, actions)}</TableName>
                  <span className="narrow">
                    {" "}
                    · {a.target} {amount(a)}
                    {typeof a.input["storeName"] === "string" ? " · " + a.input["storeName"] : ""}
                  </span>
                </>
              ),
              phone: "secondary",
            },
            {
              id: "waiting",
              label: "Waiting",
              cell: (a) => waiting(a.createdAt),
              align: "right",
              phone: "value",
            },
          ]}
        />
      )}
      {requests.data?.pendingFull && (
        <QueueCount
          text="500+ waiting for approval"
          showMore={previewPending ? () => expand({ ...expanded, pending: true }) : undefined}
        />
      )}
      {(alerts.length > 0 || unknown.length > 0) && (
        <section className="stack" id="attention" tabIndex={-1}>
          {attentionTable("alerts")}
          {attentionTable("unknown")}
        </section>
      )}
      {(pending.length >= 500 || unknown.length >= 500 || alerts.length >= 100) && (
        <small>Shows up to 500 waiting requests, 500 to check and 100 alerts.</small>
      )}
      {live && <small>Live updates</small>}
      {action && (
        <Review
          key={action.id + action.payloadSha256 + action.status}
          a={action}
          close={close}
          saved={saved}
          pauseConflict={conflict?.error?.code === "kill_switch_active"}
          renderWarning={(reason) => conflict && warning(conflict, true, reason)}
          reread={reread}
          onConflict={(value) => {
            setConflicts((items) => [
              ...items.filter((c) => c.action.id !== value.action.id),
              value,
            ]);
            if (!active && !rereading) void record.refresh();
          }}
          stale={!!stale}
        />
      )}
    </div>
  );
}
function Details({
  a,
  permission,
  decided = false,
  decider,
}: {
  a: CockpitAction;
  permission?: string;
  decided?: boolean;
  decider?: string | undefined;
}) {
  const { controls, org } = workspace.useWorkspace();
  const pattern = controls.data && matchingPolicyRule(controls.data.policy, a.action)?.action;
  const rulePath = pattern ? "/rules?rule=" + encodeURIComponent(pattern) : "/rules";
  const source = fmt.reported(a) ? "Reported by" : "Asked by";
  const resultLabel = a.status === "failed" ? "Result" : "Changes";
  const card = projectDecisionCard(a),
    trace = safeTraceUrl(a);
  return (
    <div className="stack">
      {!decided && a.rationale && <p>{a.rationale}</p>}
      {!decided && <RequestEvidence a={a} />}
      <Facts
        items={[
          ...(amount(a) ? [{ label: "Amount", value: amount(a) }] : []),
          ...(a.status !== "outcome_unknown" ? [{ label: "Target", value: a.target }] : []),
          ...(typeof a.input["storeName"] === "string"
            ? [{ label: "Store", value: a.input["storeName"] }]
            : []),
          ...(a.status === "outcome_unknown" ? [{ label: "About", value: a.target }] : []),
          {
            label: source,
            value: (a.agentName || a.agentId) + " · " + workspace.date(a.createdAt),
          },
          ...(decider ? [{ label: "Decided by", value: decider }] : []),
          ...(decided ? [{ label: resultLabel, value: a.outcome?.summary || "Not known" }] : []),
          { label: "Risk", value: fmt.humanizeRisk(a.risk) },
          ...(a.status === "pending_approval"
            ? [{ label: "Approval expires", value: workspace.date(a.expiresAt) }]
            : []),
        ]}
      />
      {Object.entries(a.input)
        .filter(
          ([key, value]) =>
            typeof value === "string" &&
            /^(message|subject|text|body|reply|recipient|to)$/i.test(key),
        )
        .map(([key, value]) => (
          <p key={key} className="whitespace-pre-wrap">
            <strong>{workspace.words(key)}</strong>
            <br />
            {String(value)}
          </p>
        ))}
      {permission && <p className="text-[0.8125rem] text-ds-muted">{permission}</p>}
      <p className="text-[0.8125rem] text-ds-muted">
        {fmt.alertDescription(a)}{" "}
        {a.policyReason === "policy_requires_approval" && (
          <Link className="underline" href={withOrgParam(rulePath, a.orgId)}>
            View rules as they are today.
          </Link>
        )}
      </p>
      {a.input["impactPreview"] != null && <ImpactPreview {...card.impact} />}
      {a.outcome && !fmt.reported(a) && (
        <p>
          {fmt.humanizeStatus(a.outcome.status)} {!decided && a.outcome.summary}
        </p>
      )}
      {!decided && a.input["impactPreview"] != null && workspace.mayManage(org) && (
        <Link
          className="underline"
          href={withOrgParam("/stops?pause=" + encodeURIComponent(a.agentId), org.id)}
        >
          Pause {a.agentName || a.agentId}
        </Link>
      )}
      {trace && (
        <a href={trace} target="_blank" rel="noreferrer">
          View trace
        </a>
      )}
    </div>
  );
}
const historyDot = "before:mr-2 before:text-ds-dim before:content-['•']";
function historyEvent(r: CockpitReceipt, actor: string) {
  if (fmt.reportedReceipt(r))
    return (
      <>
        {workspace.violationBadge(r.body["outcomeStatus"])}
        {actor}
      </>
    );
  switch (r.verb) {
    case "action.approved":
      return actor + " approved it";
    case "action.declined":
      return actor + " declined it";
    case "action.expired":
      return "Expired";
    case "action.proposed":
      if (r.body["decision"] === "require_approval") return actor + " asked for approval";
  }
  return fmt.humanizeReceiptVerb(r.verb).label + " by " + actor;
}

function ReceiptCheck({ receipt }: { receipt: CockpitReceipt }) {
  const { org } = workspace.useWorkspace();
  const check = workspace.useResource(
    useCallback(
      () =>
        cockpitApi.listReceipts(org.id, {
          afterSeq: receipt.seq - 1,
          limit: 1,
          verify: true,
        }),
      [org.id, receipt.seq],
    ),
  );
  const verification = check.data?.verification;
  const event = check.data?.receipts[0];
  const problems = verification?.errors?.map(fmt.receiptProblem) ?? [];
  const matchesEvent =
    event &&
    event.orgId === org.id &&
    event.actionId === receipt.actionId &&
    event.seq === receipt.seq &&
    event.hash === receipt.hash;
  const href = withOrgParam("/ledger?receipt=" + receipt.seq, org.id);
  if (check.error) return <workspace.Load resource={check} />;
  if (!verification) return <workspace.LoadingLine>Checking receipt</workspace.LoadingLine>;
  if (!verification.ok || !matchesEvent || receipt.seq > verification.headSeq) {
    return (
      <div role="alert">
        {problems.length ? (
          problems.map((problem, i) => (
            <div key={i}>
              <strong>
                {problem.seq === receipt.seq ? "Check failed" : "Chain check failed"} at receipt{" "}
                {problem.seq}
              </strong>
              <p>
                {problem.title} {problem.detail}
              </p>
            </div>
          ))
        ) : (
          <strong>Receipt {receipt.seq} could not be confirmed.</strong>
        )}
        <p>The record may have changed. Export the receipts and ask an owner to look.</p>
        <Link className="underline" href={href}>
          View receipt {receipt.seq}
        </Link>
      </div>
    );
  }
  return (
    <div className="flex justify-between">
      <Link className="text-[0.8125rem] text-ds-muted" href={href}>
        Receipt {receipt.seq}
      </Link>
      <Badge tone="ok">Checked</Badge>
    </div>
  );
}

function Decided({ a, receipts }: { a: CockpitAction; receipts: CockpitReceipt[] }) {
  const { user } = workspace.useWorkspace();
  const phoneExpired = usePhoneLayout() && a.status === "expired";
  const latest = receipts.at(-1);
  const decisionEvent = receipts.findLast((r) =>
    ["action.approved", "action.declined", "action.reconciled"].includes(r.verb),
  );
  const status = receipts.some((r) => r.verb === "action.declined")
    ? "declined"
    : receipts.some((r) => r.verb === "action.denied")
      ? "denied"
      : fmt.actionStatus(a);
  return (
    <div className="stack">
      <PageActions
        title={phoneExpired ? "Approvals" : workspace.label(a)}
        titleBadge={
          phoneExpired ? undefined : fmt.reported(a) ? (
            workspace.violationBadge(a.outcome?.status)
          ) : (
            <Badge tone={fmt.statusBadgeTone(status)}>{fmt.humanizeStatus(status)}</Badge>
          )
        }
        back={{ label: "Approvals", href: withOrgParam("/requests", a.orgId) }}
      >
        <RouteButton href={withOrgParam("/ledger", a.orgId)}>View receipts</RouteButton>
      </PageActions>

      {phoneExpired && (
        <div className="grid gap-1">
          <Badge tone="idle">Expired</Badge>
          <strong>{workspace.label(a)}</strong>
          <span className="text-[0.8125rem] text-ds-muted">{a.target}</span>
        </div>
      )}
      <div
        aria-label="Focused action"
        className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] items-start"
      >
        <div className="stack max-lg:order-last lg:col-start-2 lg:row-start-1">
          <Card>
            <CardContent>
              <Details
                a={a}
                decided
                decider={decisionEvent ? workspace.actorName(decisionEvent, user, [a]) : undefined}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Proof</CardTitle>
            </CardHeader>
            <CardContent className="stack">
              <Facts items={[{ label: "Receipts", value: String(receipts.length) }]} />
              {latest && <ReceiptCheck key={latest.id} receipt={latest} />}
              <Disclosure summary="For developers">
                <pre>{JSON.stringify(a, null, 2)}</pre>
              </Disclosure>
            </CardContent>
          </Card>
        </div>
        <div className="stack lg:col-start-1 lg:row-start-1">
          {(a.status === "expired" || a.rationale || extractSafeEvidence(a)) && (
            <Card>
              <CardHeader>
                <CardTitle>
                  {fmt.reported(a) ? "Agent report" : `Why ${a.agentName || a.agentId} asked`}
                </CardTitle>
              </CardHeader>
              <CardContent className="stack">
                {a.rationale && <p>{a.rationale}</p>}
                {a.status === "expired" && (
                  <p>
                    If the {fmt.actionObject(a.action)} is still needed, {a.agentName || a.agentId}{" "}
                    must ask again.
                  </p>
                )}
                <RequestEvidence a={a} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>What happened</CardTitle>
            </CardHeader>
            <CardContent className="stack">
              {fmt.newestFirst(receipts).map((r) => (
                <Link
                  className="flex justify-between gap-2"
                  key={r.id}
                  href={withOrgParam("/ledger?receipt=" + r.seq, a.orgId)}
                >
                  <div>
                    <div className={fmt.reportedReceipt(r) ? undefined : historyDot}>
                      {historyEvent(r, workspace.actorName(r, user, [a]))}
                    </div>
                    <div className="pl-3 text-[0.8125rem] text-ds-muted">
                      {[
                        r.verb === "action.expired" && "Approval window ended",
                        r.body["channel"] === "slack"
                          ? "Slack"
                          : r.body["channel"] === "cockpit"
                            ? "In Action Ledger"
                            : null,
                        ...fmt.humanizeReceiptDetails(r.verb, r.body),
                        r.verb === "action.warrant_issued" ? "One use" : "Receipt " + r.seq,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <time className="self-start whitespace-nowrap text-[0.8125rem] text-ds-dim">
                    {workspace.date(r.createdAt)}
                  </time>
                </Link>
              ))}
              {!receipts.length && <p>No receipts found.</p>}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
type Resolution = "confirmed_succeeded" | "confirmed_failed" | "compensated";
const resolutions = {
  confirmed_succeeded: ["It was done", "Confirmed done in Cockpit"],
  confirmed_failed: ["It did not run", "Confirmed did not run in Cockpit"],
  compensated: ["It was reversed", "Marked reversed in Cockpit"],
} as const;
function Review({
  a,
  close,
  saved,
  renderWarning,
  pauseConflict,
  onConflict,
  stale,
  reread,
}: {
  renderWarning: (pauseReason?: string) => React.ReactNode;
  pauseConflict: boolean;
  onConflict: (c: Conflict) => void;
  stale: boolean;
  reread: () => void;
  a: CockpitAction;
  close: () => void;
  saved: (s: string) => void;
}) {
  const { org, controls, requests } = workspace.useWorkspace();
  const lock = useWriteLock();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState<DeclineReasonCode>("missing_business_rule");
  const [note, setNote] = useState("");
  const [ref, setRef] = useState("");
  const [choice, choose] = useState<"approve" | "decline" | Resolution>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refused, refuse] = useState(false);
  const noteLength = (declining ? note : note.trim()).length;
  const longNote = noteLength > 1000;
  const noteField = {
    id: "review-note",
    "aria-invalid": longNote,
    value: note,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setNote(event.target.value),
  };
  const noteHint = (
    <small role={longNote ? "alert" : undefined}>
      {longNote
        ? noteLength.toLocaleString("en-US") + " characters. Use 1,000 or fewer."
        : "Up to 1,000 characters."}
    </small>
  );
  const longRef = ref.trim().length > 256;
  const dirty = !!(note || ref || reason !== "missing_business_rule");
  const leaveDialog = workspace.useGuard(
    dirty,
    declining
      ? "The reason and note on this " + fmt.actionObject(a.action) + " are not saved."
      : undefined,
  );
  const paused = controls.data?.activeSwitches.find(
    (s) =>
      s.scope === "org" ||
      (s.scope === "agent"
        ? s.target === a.agentId
        : s.target === "*" ||
          s.target === a.action ||
          (s.target?.endsWith(".*") && a.action.startsWith(s.target.slice(0, -1)))),
  );
  const warning = renderWarning(pauseConflict ? paused?.reason : undefined);
  const viewer = !["owner", "admin", "approver"].includes(org.role);
  const pending = a.status === "pending_approval";
  const object = fmt.actionObject(a.action);
  function confirmChoice(value: NonNullable<typeof choice>) {
    if (longNote || longRef) {
      document.getElementById(longRef ? "result-reference" : "review-note")?.focus();
      return;
    }
    choose(value);
  }
  const refund =
    object === "refund" && amount(a)
      ? amount(a) + (recipient(a) === a.target ? " on " : " to ") + recipient(a)
      : null;
  const approve = "Approve " + object;
  const next = `Approval lets ${workspace.agentLabel(a, requests.data?.actions ?? [])} attempt this ${object} once. Check Activity for the result. It can run immediately after approval.`;
  const title =
    choice === "approve"
      ? approve
      : choice === "decline"
        ? "Decline " + object
        : choice
          ? resolutions[choice][0]
          : "";
  async function send() {
    if (
      !choice ||
      longNote ||
      longRef ||
      busy ||
      (choice === "approve" && paused) ||
      viewer ||
      refused ||
      a.orgId !== org.id ||
      stale ||
      !lock.acquire()
    )
      return;
    setBusy(true);
    setError("");
    try {
      const response =
        choice === "approve" || choice === "decline"
          ? await cockpitApi.decide(org.id, a.id, decision(choice, a.payloadSha256, reason, note))
          : await cockpitApi.reconcile(org.id, a.id, {
              resolution: choice,
              note: note.trim() || resolutions[choice][1],
              ...(ref.trim() ? { providerRef: ref.trim() } : {}),
            });
      saved(
        choice === "approve" && object === "refund" && response.action.status === "approved"
          ? "Refund approved · " + [recipient(a), amount(a)].filter(Boolean).join(", ")
          : workspace.label(a) +
              " · " +
              fmt.humanizeStatus(
                choice === "decline" && response.action.status === "denied"
                  ? "declined"
                  : response.action.status,
              ),
      );
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 409) {
        onConflict({
          error: e instanceof ApiError ? e : null,
          action: a,
          attempt: choice === "approve" ? "approval" : choice === "decline" ? "decline" : "result",
        });
        if (e instanceof ApiError && e.code === "kill_switch_active") void controls.refresh();
      } else if (e.status === 403) {
        refuse(true);
        setError(
          "You do not have permission to " +
            (choice === "approve"
              ? "approve this request."
              : choice === "decline"
                ? "decline this request."
                : "record this result."),
        );
      } else setError(failure(e, "save this decision"));
      choose(undefined);
      void requests.refresh();
    } finally {
      lock.release();
      setBusy(false);
    }
  }
  return (
    <Panel
      phonePage
      recordKey={a.id}
      title={
        declining ? "Decline the " + object : refund ? "Refund " + amount(a) : workspace.label(a)
      }
      onClose={() => {
        if (!busy) workspace.requestLeave(close);
      }}
      footer={
        stale ? (
          <div className="flex w-full justify-end">
            <Button onClick={reread}>Read again</Button>
          </div>
        ) : declining ? (
          <div className="flex w-full justify-end gap-2">
            <Button
              onClick={() => {
                workspace.requestLeave(() => {
                  setNote("");
                  setReason("missing_business_rule");
                  setDeclining(false);
                });
              }}
            >
              Cancel
            </Button>
            <Button
              variant={choice || leaveDialog ? "secondary" : "primary"}
              disabled={busy || viewer || refused}
              onClick={() => confirmChoice("decline")}
            >
              Decline {object}
            </Button>
          </div>
        ) : pending ? (
          <>
            <Button disabled={viewer || refused} onClick={() => setDeclining(true)}>
              Decline
            </Button>
            <Button
              variant="primary"
              disabled={viewer || refused || !!paused}
              onClick={() => choose("approve")}
            >
              {approve}
            </Button>
          </>
        ) : !viewer && a.status === "outcome_unknown" ? (
          <div className="result-choices flex w-full justify-between gap-1">
            {(Object.keys(resolutions) as Resolution[]).map((r) => (
              <Button size="sm" disabled={busy || refused} key={r} onClick={() => confirmChoice(r)}>
                {resolutions[r][0]}
              </Button>
            ))}
          </div>
        ) : null
      }
    >
      <div className="stack" data-unsaved={dirty}>
        {leaveDialog}
        {!pauseConflict && warning}
        {!declining && (
          <>
            <Badge tone="warn">{pending ? "Waiting for approval" : "No result reported"}</Badge>
            {a.status === "outcome_unknown" && (
              <p className="text-[0.8125rem] text-ds-muted">
                Check with the provider before recording the result.
              </p>
            )}
            <Details
              a={a}
              permission={pending && !paused && !viewer && !refused && !stale ? next : ""}
            />
          </>
        )}
        {declining && (
          <>
            <p>
              {refund && refund + " is not sent. "}This records your reason and stops this request.
            </p>
            <RadioGroup
              name="reason"
              legend="Why"
              options={DECLINE_REASON_OPTIONS.map(({ code }) => ({
                value: code,
                label: fmt.humanizeReasonCode(code),
              }))}
              value={reason}
              onValueChange={(v) => setReason(v as DeclineReasonCode)}
            />
            <p className="text-[0.8125rem] text-ds-dim">
              Declining can reduce what the agent may do on its own, except when you choose “Not
              now”.
            </p>
            <label>
              What should it do next time? Optional
              <Textarea rows={3} {...noteField} />
              {noteHint}
            </label>
          </>
        )}
        {a.status === "outcome_unknown" && !viewer && !stale && (
          <>
            <label>
              Reference, optional
              <Input
                id="result-reference"
                aria-invalid={longRef}
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
              <small role={longRef ? "alert" : undefined}>
                {longRef
                  ? ref.trim().length + " characters. Use 256 or fewer."
                  : "Up to 256 characters."}
              </small>
            </label>
            <label>
              Note, optional
              <Input {...noteField} />
              {noteHint}
            </label>
          </>
        )}
        {viewer && (
          <p className="text-[0.8125rem] text-ds-muted">
            Only owners, administrators and approvers can decide or confirm results.
          </p>
        )}
        {pauseConflict && warning}
        {paused && pending && !(pauseConflict && warning) && (
          <workspace.Notice muted>
            <strong>Approval paused.</strong> {paused.reason}
          </workspace.Notice>
        )}
        {error && (
          <workspace.Notice
            action={
              <button
                className="basis-full text-right text-[0.8125rem] font-medium text-ds-muted underline"
                onClick={() => setError("")}
              >
                Dismiss
              </button>
            }
          >
            {fmt.formatSentence(error)}
          </workspace.Notice>
        )}
        {!declining && (
          <Disclosure summary="For developers">
            <pre>{JSON.stringify(a, null, 2)}</pre>
          </Disclosure>
        )}
        {choice && (
          <workspace.Confirm
            title={
              choice === "approve" && refund
                ? "Refund " + refund + "?"
                : choice === "decline"
                  ? "Decline the " + object + "?"
                  : title + "?"
            }
            label={title}
            busy={busy}
            blocked={choice === "approve" && !!paused}

            onCancel={() => choose(undefined)}
            onConfirm={send}
            error={choice === "approve" && paused ? paused.reason : ""}
          >
            {choice === "decline" && refund ? (
              refund + " is not sent. This stops the request for " + a.target + "."
            ) : (
              <>
                {[workspace.label(a), a.target, choice === "approve" && refund ? null : amount(a)]
                  .filter(Boolean)
                  .join(" · ")}
                .{" "}
                {choice === "approve"
                  ? next
                  : choice === "decline"
                    ? "This blocks the request."
                    : "This records what happened. It does not run the action."}
              </>
            )}
          </workspace.Confirm>
        )}
      </div>
    </Panel>
  );
}
