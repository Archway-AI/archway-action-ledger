import { createElement } from "react";
import { Check, Receipt, KeyRound, ScrollText } from "lucide-react";
import * as fmt from "../lib/format";
import type { FrameSearchResult } from "@archwayai/ui/frame";
import { cockpitApi, type ControlsResponse, type CockpitAction } from "../lib/api";
import { agentName, matches, label, words } from "./workspace";
export async function records(
  org: string,
  q: string,
  open: (href: string) => void,
  controls?: ControlsResponse,
  pending?: CockpitAction[],
) {
  const results: FrameSearchResult[] = [];
  function add(
    group: string,
    id: string,
    title: string,
    detail: string,
    href: string,
    extra?: string,
    violation = false,
  ) {
    if (matches(q, title, detail, id, extra))
      results.push({
        id: group + id,
        label: title,
        detail,
        group,
        hint: { Actions: "Queue + latest 100", Receipts: "First 200" }[group],
        icon: violation
          ? createElement("span", { className: "size-1.5 rounded-full bg-ds-warning-dot" })
          : createElement(
              { Actions: Check, Receipts: Receipt, Rules: ScrollText }[group] ?? KeyRound,
              { size: 16 },
            ),
        onSelect: () => open(href),
      });
  }
  const [actions, receipts] = await Promise.all([
    cockpitApi.listActions(org, { limit: 100 }),
    cockpitApi.listReceipts(org, { limit: 200 }),
  ]);
  const byId = new Map([...(pending ?? []), ...actions.actions].map((a) => [a.id, a]));
  const known = [...byId.values()];
  for (const a of known)
    add(
      "Actions",
      a.id,
      label(a),
      [
        a.target,
        a.status === "pending_approval"
          ? "Waiting for approval"
          : a.status === "outcome_unknown"
            ? "No result reported"
            : fmt.reported(a)
              ? [fmt.violationLabel, fmt.agentResult(a.outcome?.status)].filter(Boolean).join(" · ")
              : fmt.humanizeStatus(fmt.actionStatus(a)),
      ].join(" · "),
      "/requests?action=" + encodeURIComponent(a.id),
      agentName(a.agentId, known),
      fmt.reported(a),
    );
  for (const r of receipts.receipts) {
    const a = r.actionId && byId.get(r.actionId);
    add(
      "Receipts",
      String(r.seq),
      "Receipt " + r.seq,
      [
        a ? label(a) : "",
        fmt.reportedReceipt(r) ? fmt.violationLabel : fmt.humanizeReceiptVerb(r.verb).label,
        fmt.reportedReceipt(r) && fmt.agentResult(r.body["outcomeStatus"]),
      ]
        .filter(Boolean)
        .join(" · "),
      "/ledger?receipt=" + r.seq,
      [r.subjectRef, r.actionId, r.verb].join(" "),
      fmt.reportedReceipt(r),
    );
  }
  for (const k of controls?.apiKeys ?? [])
    add(
      "Agents and keys",
      k.id,
      k.name,
      agentName(k.agentId, known) + " · " + k.prefix,
      "/agents?agent=" + encodeURIComponent(k.agentId),
    );
  controls?.policy.rules.forEach((r, i) =>
    add(
      "Rules",
      String(i),
      words(r.action),
      r.description || fmt.ruleModes[r.mode],
      "/rules?rule=" + encodeURIComponent(r.action),
      r.action + " " + r.mode,
    ),
  );
  return results;
}
