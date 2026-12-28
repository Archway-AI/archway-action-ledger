"use client";
import { useRef, useState } from "react";
import { PageActions } from "@archwayai/ui/frame";
import { ruleModes } from "../../lib/format";
import { DataTable, Disclosure, Textarea, Button } from "@archwayai/ui/ui";
import { cockpitApi, type ControlsResponse } from "../../lib/api";
import * as workspace from "../../components/workspace";
type Rules = ControlsResponse["policy"]["rules"];
function ruleLabel(action: string) {
  return action === "*"
    ? "All actions"
    : action === "refund"
      ? "Refund an order"
      : action.endsWith(".*")
        ? "All " + workspace.words(action.slice(0, -2)).toLowerCase() + " actions"
        : workspace.words(action);
}
function limits(r: Rules[number]) {
  if (r.mode !== "auto") return "Does not run automatically";
  if (r.minRisk === "critical") return "Critical risk requires approval";
  if (r.maxAmountCents === undefined || r.dailyCapCents === undefined)
    return "Ask for any positive amount";
  return (
    r.maxAmountCents +
    " in the smallest unit each · " +
    r.dailyCapCents +
    " daily for the whole organization, currency not set. " +
    (r.hardDenyOverCap ? "Block" : "Ask") +
    " above either limit"
  );
}
export default function RulesPage() {
  const { org, controls } = workspace.useWorkspace();
  const editor = useRef<HTMLTextAreaElement>(null);
  const { busy, message, error, run, setError } = workspace.useMutation();
  const [pattern, focus] = workspace.useParam("rule");
  const [draft, setDraft] = useState<{ text: string; version: number }>();
  const rules = controls.data?.policy.rules;
  const saved = JSON.stringify(rules, null, 2);
  const dirty = !!draft && draft.text !== saved;
  const stale = dirty && draft.version !== controls.data?.policy.version;
  const leaveDialog = workspace.useGuard(dirty);
  if (!rules) return null;
  const can = workspace.mayManage(org);
  const rows = rules
    .map((r, i) => ({ ...r, id: String(i) }))
    .filter((r) => !pattern || r.action === pattern);
  return (
    <div className="stack" data-unsaved={dirty}>
      {leaveDialog}
      {can && dirty && (
        <PageActions>
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setError("");
            }}
          >
            Discard
          </Button>
          <Button
            variant="primary"
            disabled={busy || stale}
            onClick={() =>
              run(async () => {
                const parsed = JSON.parse(draft.text) as Rules;
                if (!Array.isArray(parsed)) throw new SyntaxError("Enter an array of rules.");
                await cockpitApi.updatePolicy(org.id, parsed);
                setDraft(undefined);
                const details = editor.current?.closest("details");
                if (details) details.open = false;
                return "Rules saved.";
              }, "rule change")
            }
          >
            Save
          </Button>
        </PageActions>
      )}
      <workspace.Success message={message} />

      {!can && (
        <p className="text-[0.8125rem] text-ds-muted">
          Only owners and administrators can change rules.
        </p>
      )}
      {stale && (
        <workspace.Notice
          action={
            <Button
              onClick={() => {
                const el = editor.current;
                if (el) {
                  el.closest("details")!.open = true;
                  el.focus();
                  el.select();
                }
              }}
            >
              See draft
            </Button>
          }
        >
          <strong>The rules changed while you were editing.</strong> Copy your draft before
          discarding it.
        </workspace.Notice>
      )}

      {pattern && (
        <div className="flex flex-wrap items-center gap-2">
          <strong>{ruleLabel(pattern)}</strong>
          <Button onClick={() => focus("")}>Show all rules</Button>
        </div>
      )}
      <DataTable
        label="Current rules"
        rows={rows}
        rowId={(r) => r.id}
        columns={[
          {
            id: "action",
            label: "Action",
            cell: (r) => <span className="font-medium">{ruleLabel(r.action)}</span>,
            detail: (r) => (
              <small>
                {r.action}
                {r.description && " · " + r.description}
              </small>
            ),
            phone: "primary",
          },
          {
            id: "mode",
            label: "Rule",
            cell: (r) => (
              <span className="max-sm:text-[0.8125rem] max-sm:text-ds-muted max-sm:before:mr-1.5 max-sm:before:inline-block max-sm:before:size-1.5 max-sm:before:rounded-full max-sm:before:bg-ds-dim">
                {ruleModes[r.mode] ?? r.mode}
              </span>
            ),
            phone: "value",
          },
          {
            id: "risk",
            label: "Treat risk as at least",
            cell: (r) => (
              <>
                <span className="narrow">Risk: </span>
                {r.minRisk ? workspace.words(r.minRisk) : "Use the reported risk"}
              </>
            ),
            phone: "secondary",
          },
          { id: "limit", label: "Spending", cell: limits, phone: "state" },
        ]}
      />
      <small>The closest rule wins. Ties use the stricter rule.</small>
      <Disclosure summary="For developers" openOnError>
        <div className="stack mt-4">
          <p className="text-[0.8125rem] text-ds-muted">
            Exact matches come first, then the longest matching prefix, then the catch-all rule.
          </p>
          <p className="text-[0.8125rem] text-ds-muted">
            Unmatched requests, critical risk and requests that ask for a person always wait for
            approval. Spending limits need a reported amount. Automatic approval of a positive
            amount requires both limits.
          </p>
          <label>
            All rules in order (JSON). Up to 200 unique action patterns.
            <Textarea
              ref={editor}
              aria-invalid={!!error}
              className="font-mono bg-ds-selected text-xs leading-5 mt-2"
              rows={error ? Math.min(14, (draft?.text ?? saved).split("\n").length) : 14}
              readOnly={!can || busy}
              value={draft?.text ?? saved}
              onChange={(e) =>
                setDraft(
                  e.target.value === saved
                    ? undefined
                    : {
                        text: e.target.value,
                        version: draft?.version ?? controls.data!.policy.version,
                      },
                )
              }
            />
          </label>
          {error && (
            <p role="alert" className="text-[0.8125rem]">
              {error}
            </p>
          )}
          {!can && (
            <p className="text-[0.8125rem] text-ds-muted">
              These rules are read-only for your role.
            </p>
          )}
        </div>
      </Disclosure>
    </div>
  );
}
