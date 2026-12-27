import { createElement } from "react";
import { Check, Receipt, KeyRound, ScrollText } from "lucide-react";
import { ruleModes, actionStatus, humanizeStatus, humanizeReceiptVerb } from "../lib/format";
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
  ) {
    if (matches(q, title, detail, id, extra))
      results.push({
        id: group + id,
        label: title,
        detail,
        group,
        hint:
          group === "Actions"
            ? "Queue + latest 100"
            : group === "Receipts"
              ? "First 200"
              : undefined,
        icon: createElement(
          group === "Actions"
            ? Check
            : group === "Receipts"
              ? Receipt
              : group === "Rules"
                ? ScrollText
                : KeyRound,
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
            : humanizeStatus(actionStatus(a)),
      ].join(" · "),
      "/requests?action=" + encodeURIComponent(a.id),
      agentName(a.agentId, known),
    );
  for (const r of receipts.receipts) {
    const a = r.actionId && byId.get(r.actionId);
    add(
      "Receipts",
      String(r.seq),
      "Receipt " + r.seq,
      [a ? label(a) : "", humanizeReceiptVerb(r.verb).label].filter(Boolean).join(" · "),
      "/ledger?receipt=" + r.seq,
      [r.subjectRef, r.actionId, r.verb].join(" "),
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
      r.description || ruleModes[r.mode],
      "/rules?rule=" + encodeURIComponent(r.action),
      r.action + " " + r.mode,
    ),
  );
  return results;
}
