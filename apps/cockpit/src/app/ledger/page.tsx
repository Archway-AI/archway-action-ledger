"use client";
import { ListFilter } from "../../components/list-filter";
import { TableName } from "../../components/table-name";
import { Panel } from "../../components/panel";
import { EmptyState } from "@archwayai/ui/ui";
import { Receipt, Search, TriangleAlert } from "lucide-react";
import { downloadBundle, saveJson } from "../../lib/exports";
import { useState, useCallback } from "react";
import { PageActions } from "@archwayai/ui/frame";
import { Button, Facts, DataTable, FilterChips, Badge, Disclosure } from "@archwayai/ui/ui";
import { RouteButton } from "../../components/route-button";
import { failure, cockpitApi, type CockpitReceipt } from "../../lib/api";
import * as fmt from "../../lib/format";
import * as workspace from "../../components/workspace";
import { withOrgParam } from "../../lib/org-selection";

const actorLabel = (value: string) =>
  value === "human" || value === "user"
    ? "Person"
    : value === "agent"
      ? "Agent"
      : value === "system"
        ? "System"
        : value;
const receiptSearchText = (r: CockpitReceipt) =>
  fmt.humanizeReceiptVerb(r.verb).label + (fmt.reportedReceipt(r) ? " " + fmt.violationLabel : "");
function receiptBadge(r: CockpitReceipt) {
  if (fmt.reportedReceipt(r)) return workspace.violationBadge(r.body["outcomeStatus"]);
  const { tone, label: text } = fmt.humanizeReceiptVerb(r.verb);
  return <Badge tone={tone === "neutral" ? "idle" : tone}>{text}</Badge>;
}
export default function LedgerPage() {
  const {
    org: { id: orgId },
    user,
    requests,
  } = workspace.useWorkspace();
  const [exportError, setExportError] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [actor, setActor] = useState("");
  const [id, select, remember] = workspace.useRecordParam("receipt");
  const [more, setMore] = useState<CockpitReceipt[]>([]);
  const ledger = workspace.useResource(
    useCallback(() => cockpitApi.listReceipts(orgId, { limit: 200, verify: true }), [orgId]),
  );
  const { notice, retry } = workspace.usePageRead(ledger);
  const recent = workspace.useResource(
    useCallback(() => cockpitApi.listActions(orgId, { limit: 100 }), [orgId]),
  );
  const list = fmt.newestFirst(
    new Map([...(ledger.data?.receipts ?? []), ...more].map((r) => [r.seq, r])).values(),
  );
  const found = list.find((r) => String(r.seq) === id);
  const validSequence = Number.isSafeInteger(+id) && +id > 0;
  const single = workspace.useResource(
    useCallback(
      () =>
        id && !found && validSequence
          ? cockpitApi.listReceipts(orgId, { afterSeq: +id - 1, limit: 1 })
          : Promise.resolve(null),
      [orgId, id, found, validSequence],
    ),
  );
  const record = found ?? single.data?.receipts.find((r) => String(r.seq) === id);
  const verification = ledger.data?.verification;
  const known = [...(recent.data?.actions ?? []), ...(requests.data?.actions ?? [])];
  const by = (r: CockpitReceipt) => workspace.actorName(r, user, known);
  const linked = known.find((a) => a.orgId === orgId && a.id === record?.actionId);
  const store = linked?.input["storeName"];
  const result =
    linked &&
    (linked.status === "succeeded" || linked.status === "failed") &&
    record?.verb === "action." + linked.status &&
    record.payloadSha256 === linked.payloadSha256
      ? linked.outcome?.summary?.trim()
      : undefined;
  const approval =
    record?.actionId &&
    list.find(
      (r) => r.actionId === record.actionId && r.verb === "action.approved" && r.seq <= record.seq,
    );
  const names = new Map(recent.data?.actions.map((a) => [a.id, workspace.label(a)]));
  const about = (r: CockpitReceipt) =>
    r.actionId
      ? names.get(r.actionId) || r.actionId
      : fmt.humanizeReceiptDetails(r.verb, r.body).join(" · ") ||
        r.body["name"]?.toString() ||
        r.verb;
  const rows = list.filter(
    (r) =>
      (!actor || actor === r.actorType) &&
      (!filter || filter === r.verb) &&
      workspace.matches(q, r.seq, about(r), by(r), receiptSearchText(r), r.subjectRef, r.actionId),
  );
  const reportBesidePanel = record && rows.some(fmt.reportedReceipt);
  const [busy, setBusy] = useState(false);
  async function showMore() {
    setBusy(true);
    setError(null);
    try {
      const res = await cockpitApi.listReceipts(orgId, { afterSeq: list[0]?.seq, limit: 200 });
      setMore((old) => [...old, ...res.receipts]);
    } catch (e) {
      setError(failure(e, "load more receipts"));
    } finally {
      setBusy(false);
    }
  }
  const failures = new Set(verification?.errors?.map((issue) => issue.seq));
  const problems = verification?.errors?.map(fmt.receiptProblem) ?? [];
  const failed = verification && !verification.ok;
  const chainFailure = failures.size
    ? "Chain check failed at receipt " + [...failures].join(", ")
    : "Chain check failed";
  const checked = verification && record && record.seq <= verification.headSeq;
  const keyPrefix =
    record?.verb === "api_key.created" && typeof record.body["prefix"] === "string"
      ? record.body["prefix"]
      : "";
  const check =
    verification || (!ledger.data && !ledger.error) ? (
      !verification || verification.ok ? (
        <div className="flex flex-wrap justify-between gap-2">
          {verification ? (
            <Badge tone="ok">{verification.count.toLocaleString("en-US")} receipts checked</Badge>
          ) : (
            <Badge tone="idle">Checking receipts</Badge>
          )}
          <small className="text-[0.8125rem] text-ds-dim">
            Each receipt links to the one before it, so a change shows.
          </small>
        </div>
      ) : (
        <div role="alert" className="stack">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ds-line px-3 py-2">
            <TriangleAlert size={16} aria-hidden />
            <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-1.5rem)] text-ds-foreground">
              {!problems.length && <strong>Receipt chain check failed. </strong>}
              {problems.map((problem, i) => (
                <span key={i}>
                  <strong className="mr-1.5">{problem.title}</strong> {problem.detail}{" "}
                </span>
              ))}
              <span className="text-[0.8125rem] text-ds-muted">
                The record may have changed. Export the receipts and ask an owner to look.
              </span>
            </div>
            <Button onClick={ledger.refresh}>Check again</Button>
          </div>
          {[...failures].map((seq) => (
            <strong key={seq}>● Check failed at receipt {seq}</strong>
          ))}
        </div>
      )
    ) : null;
  return (
    <div className="stack" onClickCapture={remember}>
      {notice}
      <PageActions>
        <Button variant="secondary" onClick={() => downloadBundle(orgId, setExportError)}>
          Export
        </Button>
      </PageActions>
      {ledger.data && ledger.error && <workspace.Load resource={ledger} />}
      {check}

      <ListFilter
        query={q}
        label="Search receipts"
        onSearch={setQ}
        menu={{
          label: "Who acted",
          value: actor,
          onValueChange: setActor,
          options: [
            { value: "", label: "Everyone" },
            ...[...new Set(list.map((r) => r.actorType))].map((value) => ({
              value,
              label: actorLabel(value),
            })),
          ],
        }}
      >
        <FilterChips
          label="What happened"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "", label: "All" },
            ...["action.proposed", "action.succeeded", "action.denied"].map((value) => ({
              value,
              label: fmt.humanizeReceiptVerb(value).label,
            })),
          ]}
        />
      </ListFilter>
      {exportError && (
        <workspace.Notice
          action={
            <Button size="sm" onClick={() => downloadBundle(orgId, setExportError)}>
              Try export again
            </Button>
          }
        >
          <strong>Could not export receipts</strong>{" "}
          {exportError.startsWith("Could not export receipts.")
            ? exportError.replace("Could not export receipts.", "")
            : exportError}
        </workspace.Notice>
      )}
      {id &&
        !record &&
        (single.data === undefined && !single.error ? (
          <workspace.LoadingLine>Loading receipt {id}</workspace.LoadingLine>
        ) : (
          <workspace.Notice
            muted={single.issue === "slow"}
            action={
              <div className="flex flex-wrap justify-end gap-2 max-sm:basis-full">
                <Button size="sm" onClick={() => select("")}>
                  Back to receipts
                </Button>
                {validSequence && (
                  <Button size="sm" onClick={single.refresh}>
                    Try again
                  </Button>
                )}
              </div>
            }
          >
            {!single.error || single.issue === "missing" ? (
              <strong>Receipt {id} was not found</strong>
            ) : (
              <>
                <strong>
                  {single.issue === "slow" ? "Still loading" : "Could not load"} receipt {id}.
                </strong>{" "}
                <span className="text-ds-muted">{single.error}</span>
              </>
            )}
          </workspace.Notice>
        ))}
      {error && (
        <workspace.Notice
          action={
            <Button autoFocus size="sm" disabled={busy} onClick={showMore}>
              Try again
            </Button>
          }
        >
          <strong>Could not load more receipts</strong>{" "}
          <span className="text-ds-muted">
            {rows.length === list.length
              ? list.length === 1
                ? "The first receipt is still shown."
                : "The first " + list.length + " are still shown."
              : list.length + " receipts still loaded."}{" "}
            {error.replace(/^Could not load more receipts\. ?/, "")}
          </span>
        </workspace.Notice>
      )}
      {!ledger.data && ledger.error ? (
        <workspace.LoadFailure
          resource={{ ...ledger, refresh: retry }}
          title="Could not load receipts"
          className="md:pt-9"
        />
      ) : ledger.data && !rows.length ? (
        <EmptyState
          className={!list.length ? "md:pt-[5.75rem]" : verification ? "md:pt-0" : "md:pt-9"}
          icon={list.length ? <Search /> : <Receipt />}
          title={list.length ? "No matching receipts" : "No receipts yet"}
          secondaryLabel={q || filter || actor ? "Clear search" : undefined}
          onSecondary={() => {
            setQ("");
            setFilter("");
            setActor("");
          }}
          description={
            list.length
              ? "Check the search or filters. Search checks the receipts loaded here."
              : "Receipts will appear when an agent reports work."
          }
        />
      ) : (
        <DataTable
          label="Receipts"
          loadingRows={7}
          rows={rows}
          rowId={(r) => String(r.seq)}
          rowLabel={(r) => "Receipt " + r.seq}
          currentId={id}
          onOpen={(r) => select(String(r.seq))}
          state={ledger.data ? "ready" : "loading"}
          columns={[
            {
              id: "receipt",
              label: "Receipt",
              width: reportBesidePanel ? "5.5rem" : "14%",
              cell: (r) => (
                <>
                  <span className="compact">Receipt </span>
                  {r.seq}{" "}
                  {failures.has(r.seq) && (
                    <span className="receipt-failure sr-only">Receipt verification failed</span>
                  )}
                  <span className="compact">
                    {" "}
                    · <TableName>{by(r)}</TableName>
                  </span>
                </>
              ),
              phone: "secondary",
            },
            {
              id: "what",
              label: "What happened",
              width: reportBesidePanel ? "11rem" : undefined,
              cell: receiptBadge,
              phone: "state",
            },
            { id: "about", label: "About", width: "30%", cell: about, phone: "primary" },
            { id: "by", label: "By", cell: (r) => <TableName>{by(r)}</TableName> },
            {
              id: "when",
              label: "When",
              width: "21%",
              cell: (r) => workspace.date(r.createdAt),
              align: "right",
              phone: "value",
            },
          ]}
        />
      )}
      {verification && (list.length > 0 || verification.count > 0) && (
        <div className="table-count flex items-center justify-between gap-3 px-4">
          <small className="text-ds-muted text-[0.8125rem]">
            {rows.length !== list.length && rows.length + " shown · "}
            {list.length} of {verification.count.toLocaleString("en-US")} loaded, starting with the
            oldest. Search checks loaded receipts. Export includes all receipts.
          </small>
          {list.length < verification.count && (
            <Button className="shrink-0" size="sm" disabled={busy} onClick={showMore}>
              Show more
            </Button>
          )}
        </div>
      )}
      {record && (
        <Panel
          phonePage
          title={"Receipt " + record.seq}
          onClose={() => select("")}
          footer={
            <>
              {record.actionId && (
                <RouteButton
                  size="sm"
                  href={withOrgParam(
                    "/requests?action=" + encodeURIComponent(record.actionId),
                    orgId,
                  )}
                >
                  View request
                </RouteButton>
              )}
              <Button size="sm" onClick={ledger.refresh}>
                Check again
              </Button>
              <Button
                size="sm"
                className="ml-6 max-sm:ml-1"
                aria-label="Download receipt"
                onClick={() => saveJson(record, "receipt-" + record.seq + ".json")}
              >
                Download
              </Button>
            </>
          }
        >
          <div className="stack">
            {receiptBadge(record)}
            <workspace.Load resource={ledger} />
            <strong>{about(record)}</strong>
            <Facts
              className="[&_dt]:shrink-0 [&_dt]:whitespace-nowrap [&_dd]:min-w-0"
              items={[
                { label: "By", value: by(record) },
                ...(record.actionId
                  ? [
                      {
                        label: "Approved by",
                        value: approval
                          ? by(approval) + ", receipt " + approval.seq
                          : "No approval shown",
                      },
                    ]
                  : []),
                ...(typeof store === "string" && store.trim()
                  ? [{ label: "Store", value: store }]
                  : []),
                {
                  label: "Result",
                  value: keyPrefix.startsWith("al_dev_")
                    ? "Development key created"
                    : keyPrefix.startsWith("al_live_")
                      ? "Live key created"
                      : result
                        ? `From the request (not checked with this receipt) · ${result}`
                        : receiptBadge(record),
                },
                { label: "When", value: workspace.date(record.createdAt) },
                {
                  label: "Checked",
                  value: (
                    <Badge tone={failed ? "bad" : checked ? "ok" : "warn"}>
                      {failed
                        ? failures.has(record.seq)
                          ? "Check failed"
                          : chainFailure
                        : checked
                          ? "Unchanged"
                          : "Not checked"}
                    </Badge>
                  ),
                },
              ]}
            />
            {failed && (
              <div role="alert" className="text-ds-dim! text-[0.8125rem]">
                {problems.map((problem, i) => (
                  <p key={i}>
                    {problem.title} {problem.detail}
                  </p>
                ))}
                Export the receipts and ask an owner to look.
              </div>
            )}
            {verification && !checked && <small>This receipt came after the last check.</small>}
            {fmt.humanizeReceiptDetails(record.verb, record.body).join(" · ")}
            <Disclosure summary="For developers">
              <div className="rounded-md bg-ds-selected p-3 font-mono text-xs min-w-0">
                {Object.entries({
                  hash: record.hash,
                  previous: record.prevHash || "None",
                  action: record.actionId,
                  head: verification?.headHash,
                }).map(
                  ([name, value]) =>
                    value && (
                      <div key={name} className="flex gap-2">
                        <span className="w-16 shrink-0">{name}</span>
                        <span
                          tabIndex={0}
                          title={value}
                          className="truncate focus:whitespace-normal hover:whitespace-normal"
                        >
                          {value}
                        </span>
                      </div>
                    ),
                )}
                <code className="block mt-4">
                  action-ledger verify-receipt action-ledger-receipts.json
                </code>
              </div>
              <small>Run this command on the complete export.</small>
            </Disclosure>
          </div>
        </Panel>
      )}
    </div>
  );
}
