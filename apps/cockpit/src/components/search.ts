import { createElement } from "react";
import { Check, Receipt, KeyRound, ScrollText, TriangleAlert } from "lucide-react";
import * as fmt from "../lib/format";
import type { FrameSearchResult } from "@archwayai/ui/frame";
import * as api from "../lib/api";
import { agentName, matches, label, words } from "./workspace";
function offline(error: unknown): undefined {
  if (error instanceof api.ConnectionError) return;
  if (error instanceof api.ApiError && error.status >= 500) return;
  throw error;
}

export async function records(
  org: string,
  q: string,
  open: (href: string) => void,
  controls: api.ControlsResponse | undefined,
  pending: api.CockpitAction[] | undefined,
) {
  const [actions, receipts] = await Promise.all([
    api.cockpitApi.listActions(org, { limit: 100 }).catch(offline),
    api.cockpitApi.listReceipts(org, { limit: 200 }).catch(offline),
  ]);
  const byId = new Map([...(pending ?? []), ...(actions?.actions ?? [])].map((a) => [a.id, a]));
  const known = [...byId.values()];
  const results: FrameSearchResult[] = [];
  const scope = pending ? (actions ? "Queue + latest 100" : "Loaded queue") : "Latest 100";
  const hints: Record<string, string> = { Actions: scope, Receipts: "First 200" };
  const icons: Record<string, typeof Check> = {
    Actions: Check,
    Receipts: Receipt,
    Rules: ScrollText,
    Unavailable: TriangleAlert,
  };
  function add(
    group: string,
    id: string,
    title: string,
    detail: string,
    href: string,
    extra?: string,
    violation = false,
  ) {
    if (group !== "Unavailable" && !matches(q, title, detail, id, extra)) return;
    results.push({
      id: group + id,
      label: title,
      detail,
      group,
      hint: hints[group],
      icon: violation
        ? createElement("span", { className: "size-1.5 rounded-full bg-ds-warning-dot" })
        : createElement(icons[group] ?? KeyRound, { size: 16 }),
      onSelect: () => open(href),
    });
  }
  if (!actions) add("Unavailable", "actions", "Recent actions", "Open Approvals", "/requests");
  if (!receipts) add("Unavailable", "receipts", "Receipts", "Open Receipts", "/ledger");
  if (!pending) add("Unavailable", "queue", "Approval queue", "Open Approvals", "/requests");
  if (!controls) {
    add("Unavailable", "rules", "Rules", "Open Rules", "/rules");
    add("Unavailable", "keys", "Agents and keys", "Open Agents and keys", "/agents");
  }
  for (const a of known) {
    const status =
      a.status === "pending_approval"
        ? "Waiting for approval"
        : a.status === "outcome_unknown"
          ? "No result reported"
          : fmt.humanizeStatus(fmt.actionStatus(a));
    const violation = fmt.reported(a);
    const note = violation && fmt.agentResult(a.outcome?.status);
    const detail = [a.target, violation ? fmt.violationLabel : status, note]
      .filter(Boolean)
      .join(" · ");
    const href = "/requests?action=" + encodeURIComponent(a.id);
    add("Actions", a.id, label(a), detail, href, agentName(a.agentId, known), violation);
  }
  for (const r of receipts?.receipts ?? []) {
    const a = r.actionId && byId.get(r.actionId);
    const violation = fmt.reportedReceipt(r);
    const title = violation ? fmt.violationLabel : fmt.humanizeReceiptVerb(r.verb).label;
    const note = violation && fmt.agentResult(r.body["outcomeStatus"]);
    const detail = [a && label(a), title, note].filter(Boolean).join(" · ");
    const text = [r.subjectRef, r.actionId, r.verb].join(" ");
    const href = "/ledger?receipt=" + r.seq;
    add("Receipts", String(r.seq), "Receipt " + r.seq, detail, href, text, violation);
  }
  for (const k of controls?.apiKeys ?? []) {
    const detail = agentName(k.agentId, known) + " · " + k.prefix;
    add("Agents and keys", k.id, k.name, detail, "/agents?agent=" + encodeURIComponent(k.agentId));
  }
  controls?.policy.rules.forEach((r, i) => {
    const detail = r.description || fmt.ruleModes[r.mode];
    const href = "/rules?rule=" + encodeURIComponent(r.action);
    add("Rules", String(i), words(r.action), detail, href, r.action + " " + r.mode);
  });
  return results;
}
