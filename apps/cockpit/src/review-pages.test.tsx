import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ToastProvider } from "@archwayai/ui/ui";
import { DECLINE_REASON_OPTIONS } from "@archwayai/ui/decision";
import { ApiError, cockpitApi, type CockpitAction, type CockpitReceipt } from "./lib/api";
import {
  Workspace,
  useWorkspace,
  attention,
  date,
  queue,
  type Queue,
} from "./components/workspace";
import Requests from "./app/requests/page";
import Agents from "./app/agents/page";
import Stops from "./app/stops/page";
import { records } from "./components/search";
import * as workspace from "./components/workspace";
import Activity from "./app/activity/page";
import Ledger from "./app/ledger/page";
import Brief from "./app/brief/page";
import { ConflictNotice } from "./app/requests/conflict-notice";
import { decision } from "./app/requests/decision";

let query = "";
const resources: unknown[] = [];
const reads: Array<() => Promise<unknown>> = [];
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({}),
}));
vi.mock("./components/workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./components/workspace")>()),
  useResource: (read: () => Promise<unknown>) => {
    reads.push(read);
    const answer = resources.shift();
    return answer instanceof Error
      ? { error: answer.message, refresh: vi.fn() }
      : { data: answer, error: "", refresh: vi.fn() };
  },
}));
// The shared panel portals its body into the browser frame after mount.
vi.mock("@archwayai/ui/ui", async (original) => ({
  ...(await original<typeof import("@archwayai/ui/ui")>()),
  SidePanel: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <aside>
      {children}
      {footer}
    </aside>
  ),
}));

const user = { userId: "u", name: "Sam Jones", email: "sam@example.org" };
const action: CockpitAction = {
  orgId: "org",
  id: "order",
  action: "refund",
  agentId: "desk",
  agentName: "Service desk",
  status: "succeeded",
  policyReason: "policy_requires_approval",
  risk: "standard",
  target: "Order 123",
  input: {},
  subjectRef: null,
  amountCents: 5200,
  currency: "USD",
  payloadSha256: "c".repeat(64),
  summary: "Refund a returned cup",
  rationale: "Item returned intact",
  trace: { url: "https://example.org/trace" },
  outcome: { status: "positive", summary: "Refund received" },
  createdAt: "2026-01-01T12:03:00Z",
  expiresAt: "2026-01-01T13:03:00Z",
  approvalUrl: "/requests",
};
const receipt: CockpitReceipt = {
  orgId: "org",
  id: "one",
  seq: 1,
  actionId: "order",
  verb: "action.approved",
  actorType: "human",
  actorId: user.userId,
  payloadSha256: action.payloadSha256,
  body: {},
  bodyDigest: "b".repeat(64),
  subjectRef: null,
  createdAt: action.createdAt,
  prevHash: "",
  hash: "f".repeat(64),
};
const empty: Queue = { actions: [], pendingFull: false, unknownFull: false, alertsFull: false };
function show(Page: () => ReactNode, params: string, data = empty, ...answers: unknown[]) {
  query = params;
  reads.length = 0;
  resources.splice(0, resources.length, ...answers);
  const resource = { issue: undefined, error: "", refresh: async () => {} };
  return renderToStaticMarkup(
    <Workspace.Provider
      value={{
        user,
        orgLabel: "Local",
        org: { id: "org", name: "Local", slug: "local", role: "admin" },
        controls: {
          ...resource,
          data: {
            policy: {
              version: 1,
              rules: ["*", "ab.*", "ab.c.*", "ab.c"].map((pattern) => ({
                action: pattern,
                mode: "require_approval" as const,
              })),
            },
            activeSwitches: [],
            apiKeys: [],
          },
        },
        requests: { ...resource, data },
      }}
    >
      <ToastProvider>
        <Page />
      </ToastProvider>
    </Workspace.Provider>,
  );
}
it("renders the focused request and activity proof with a native disclosure", () => {
  for (const html of [
    show(Requests, "action=order", empty, { action, receipts: [receipt] }),
    show(Activity, "action=order", empty, { actions: [action], feedback: [] }),
  ]) {
    const details = html.match(
      /<details[^>]*><summary[^>]*>.*?For developers.*?<\/summary>([\s\S]*?)<\/details>/,
    );
    expect(details?.[1]).toContain(action.payloadSha256);
    expect(details?.[1]).toContain("Item returned intact");
    expect(details?.[1]).toContain("policy_requires_approval");
    const visible = html.replace(/<details[\s\S]*?<\/details>/g, "");
    expect(visible).not.toContain(action.payloadSha256);
    expect(visible).not.toContain("Item returned intactRefund received");
    expect(visible).toContain("Refund received");
    expect(visible).toContain("Item returned intact");
    expect(visible).toContain('href="https://example.org/trace"');
  }
});
it("shows a receipt's own result, person, check and digest", () => {
  const html = show(
    Ledger,
    "receipt=1",
    empty,
    { receipts: [receipt], verification: { count: 1, headSeq: 1, ok: true } },
    { actions: [action] },
  );
  const panel = html.split("<aside>")[1];
  for (const text of [
    "Approved by",
    "Sam Jones",
    "Unchanged",
    "View request",
    "Download receipt",
    receipt.hash,
  ])
    expect(panel).toContain(text);
  expect(panel).not.toContain("receipts checked");
  const failed = show(
    Ledger,
    "receipt=1",
    empty,
    {
      receipts: [receipt],
      verification: {
        count: 1,
        headSeq: 1,
        ok: false,
        errors: [{ index: 0, seq: 1, reason: "Mismatch" }],
      },
    },
    { actions: [action] },
  );
  expect(failed).toContain("Check failed at receipt 1");
  expect(failed.split("<aside>")[1]).toContain("Check failed");
  expect(failed.split("<aside>")[1]).toContain("Check again");
  expect(failed).not.toContain("Unchanged");
  const other = show(
    Ledger,
    "receipt=1",
    empty,
    {
      receipts: [receipt],
      verification: {
        count: 3,
        headSeq: 3,
        ok: false,
        errors: [{ index: 2, seq: 3, reason: "hash_mismatch" }],
      },
    },
    { actions: [action] },
  ).split("<aside>")[1];
  expect(other).toContain("Chain check failed at receipt 3");
  expect(other).not.toContain(">Check failed<");
  expect(other).not.toContain("Unchanged");
});
it("keeps Brief read-only, including when it lists decisions", () => {
  const html = show(Brief, "", empty, {
    counts: {},
    notableDecisions: [
      {
        id: "d",
        actionId: action.id,
        action: "refund",
        actorLabel: user.name,
        verdict: "approve",
        channel: "cockpit",
        target: action.target,
        createdAt: action.createdAt,
      },
    ],
  });
  expect(html).toContain("Inspect");
  expect(html).toContain("Sam Jones approved");
  expect(html).toContain("/requests?action=order&amp;org=org");
  expect(html.match(/<button[^>]*>.*?<\/button>/g)).toEqual([
    expect.stringContaining("Export feedback"),
  ]);
});
it("counts only actionable requests, including when alerts overlap or remain alone", async () => {
  const old = { ...action, policyViolation: true };
  const pending = { ...action, id: "new", status: "pending_approval" };
  const unknown = { ...action, id: "check", status: "outcome_unknown", policyViolation: true };
  expect(attention({ ...empty, actions: [pending, unknown, old] })).toBe(2);
  expect(show(Requests, "", { ...empty, actions: [old] })).toContain("No requests waiting");
  const list = vi.spyOn(cockpitApi, "listActions").mockImplementation(async (org, opts) => {
    expect(org).toBe("org");
    const row = opts?.policyViolation
      ? old
      : opts?.status === "outcome_unknown"
        ? unknown
        : pending;
    return {
      actions: Array.from({ length: opts!.limit! }, (_, i) => ({
        ...row,
        id: row.id + i,
        policyViolation: !!opts?.policyViolation,
      })),
    };
  });
  try {
    const full = await queue("org");
    expect(attention(full)).toBe("500+");
    const html = show(Requests, "", full);
    for (const text of ["500+ waiting for approval", "500+ to check", "100+ alerts"])
      expect(html).toContain(text);
  } finally {
    list.mockRestore();
  }
});
it("renders a dismissible conflict with the refreshed decision and only known identities", () => {
  const conflict = {
    action,
    attempt: "approval",
    error: new ApiError(409, "action_already_decided", ""),
  };
  const record = {
    action: { ...action, status: "denied" },
    receipts: [{ ...receipt, verb: "action.declined" }],
  };
  const html = renderToStaticMarkup(
    <ConflictNotice conflict={conflict} record={record} user={user} dismiss={vi.fn()} />,
  );
  expect(html.replace(/<[^>]+>/g, "")).toMatch(
    /Your approval did not count. Sam Jones declined this at \d\d:\d\d/,
  );
  expect(html).toContain("Dismiss");
  expect(
    renderToStaticMarkup(<ConflictNotice conflict={conflict} record={record} dismiss={vi.fn()} />),
  ).toContain("Someone else decided first. Current state: Declined.");
  expect(
    renderToStaticMarkup(
      <ConflictNotice
        conflict={{ ...conflict, error: new ApiError(409, "payload_digest_mismatch", "") }}
        dismiss={vi.fn()}
      />,
    ),
  ).toContain("This request changed. Read it again before you decide.");
});
it("preserves every decline code and exact serialized decision fields", () => {
  const codes = DECLINE_REASON_OPTIONS.map((o) => o.code);
  expect(codes).toEqual([
    "missing_business_rule",
    "wrong_judgment",
    "wrong_tone_or_creative",
    "bad_or_stale_data",
    "timing_only",
  ]);
  for (const code of codes) {
    expect(decision("decline", "digest", code, "note")).toEqual({
      verdict: "decline",
      payloadSha256: "digest",
      declineReason: code,
      note: "note",
    });
    expect(JSON.parse(JSON.stringify(decision("decline", "digest", code, "")))).toEqual({
      verdict: "decline",
      payloadSha256: "digest",
      declineReason: code,
    });
    expect(decision("approve", "digest", code, "note")).toEqual({
      verdict: "approve",
      payloadSha256: "digest",
    });
  }
});

it("uses the selected organization for every record read without a query override", async () => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(new URL(url, "https://example.org").pathname);
    return Response.json({ actions: [], feedback: [], receipts: [] });
  });
  try {
    for (const Page of [Requests, Activity, Ledger, Brief]) {
      show(Page, "action=order&receipt=1");
      await Promise.all(reads.map((load) => load()));
    }
    expect(paths).toContain("/v1/orgs/org/actions/order");
    expect(paths).toContain("/v1/orgs/org/brief");
    expect(paths).toContain("/v1/orgs/org/receipts");
    expect(paths).toContain("/v1/orgs/org/feedback");
    expect(paths.every((path) => path.startsWith("/v1/orgs/org/"))).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("distinguishes a human decline from a rule block on Activity", () => {
  const html = show(Activity, "", empty, {
    actions: [
      { ...action, id: "a", status: "denied", outcome: null },
      {
        ...action,
        id: "b",
        target: "Moss bowl",
        status: "denied",
        outcome: null,
        policyReason: "policy_rule_denied",
      },
    ],
    feedback: [],
  });
  expect(html).toContain("Declined");
  expect(html).toContain("Blocked");
  expect(html).toContain("Blocked by policy rule · Moss bowl");
});

it.each([
  ["ab.c", "ab.c"],
  ["ab.c.d", "ab.c.*"],
  ["ab.other", "ab.*"],
  ["abc.d", "*"],
])("links %s to the current matching rule %s", (name, pattern) => {
  const html = show(Requests, "action=order", empty, {
    action: { ...action, action: name },
    receipts: [receipt],
  });
  expect(html).toContain("/rules?rule=" + pattern + "&amp;org=org");
  expect(html).toContain("View rules as they are today.");
});

it("groups recent activity by actual status without assuming a date range", () => {
  const html = show(Activity, "", empty, {
    actions: [action, { ...action, id: "failed", status: "failed" }],
    feedback: [],
  });
  expect(html).toContain("Completed");
  expect(html).toContain("Failed");
  expect(html).not.toContain("Done today");
});

it("does not date a completion from creation or an unrelated receipt", () => {
  const createdAt = new Date().toISOString();
  const feed = { actions: [{ ...action, createdAt }], feedback: [] };
  const success = { ...receipt, verb: "action.succeeded", createdAt };
  for (const receipts of [
    [],
    [receipt],
    [{ ...success, orgId: "elsewhere" }],
    [{ ...success, payloadSha256: "other" }],
    [{ ...success, createdAt: "" }],
  ]) {
    const result = show(Activity, "", empty, feed, null, receipts);
    expect(result).toContain("Completed");
    expect(result).toContain("Created");
    expect(result).not.toContain("Done today");
  }
});

it("requires every completion in the group to have a dated receipt", () => {
  const createdAt = new Date().toISOString();
  const html = show(
    Activity,
    "",
    empty,
    { actions: [action, { ...action, id: "unlinked", createdAt }], feedback: [] },
    null,
    [{ ...receipt, createdAt, verb: "action.succeeded" }],
  );
  expect(html).not.toContain("Done today");
});

function LastStops({ paused }: { paused: boolean }) {
  const current = useWorkspace();
  const controls = current.controls;
  if (!controls.data) throw new Error("Missing control fixture");
  const activeSwitches = paused
    ? [{ id: "one", scope: "org" as const, target: null, reason: "Review inventory" }]
    : [];
  return (
    <Workspace.Provider
      value={{
        ...current,
        controls: {
          ...controls,
          error: "Refresh failed",
          data: { ...controls.data, activeSwitches },
        },
      }}
    >
      <Stops />
    </Workspace.Provider>
  );
}

it("labels the last known stop state when refresh fails", () => {
  const none = show(() => <LastStops paused={false} />, "", empty);
  expect(none).toContain("No stops at last check.");
  expect(none).not.toContain("No stops are on.");
  const on = show(() => <LastStops paused />, "", { ...empty, actions: [action] });
  expect(on).toContain("All agents were paused.");
  expect(on).toContain("Stops at last check");
  expect(on).toContain("Review inventory");
  expect(on).not.toContain("All agents are paused.");
  expect(show(Stops, "", empty)).toContain("No stops are on.");
});

it("lists observed agents without keys and offers a scoped pause", () => {
  const data = { ...empty, actions: [action] };
  expect(show(Agents, "", data)).toContain("Service desk");
  const stops = show(Stops, "", data);
  expect(stops).toContain("Service desk");
  expect(stops).toContain(">Pause<");
});

it("opens recent work for exactly one agent in the selected organization", () => {
  const warehouse = { ...action, agentId: "stock&org=other+2" };
  const agents = show(Agents, "", { ...empty, actions: [warehouse] });
  expect(agents).toContain('href="/activity?agent=stock%26org%3Dother%2B2&amp;org=org"');
  expect(agents).toContain("Recent work");
  const other = { ...action, id: "second", summary: "Another agent's order" };
  const feed = { actions: [warehouse, other], feedback: [] };
  const work = show(Activity, "agent=stock%26org%3Dother%2B2&org=org", empty, feed);
  expect(work).toContain("Refund a returned cup");
  expect(work).not.toContain("Another agent");
  expect(work).toContain("Remove Agent filter");
  expect(work).toContain("latest 100 actions");
  expect(show(Activity, "org=org", empty, feed)).toContain("Another agent");
  expect(show(Activity, "org=org&agent=unknown", empty, feed)).toContain(
    "No matches in loaded actions",
  );
});

import General from "./app/settings/page";
import Exports from "./app/settings/export/page";
it("shows approval roles and both export shortcuts", () => {
  expect(show(General, "")).toContain("Owners, administrators and approvers");
  const html = show(Exports, "");
  expect(html).toContain("Export receipts");
  expect(html).toContain("Export feedback");
  expect(html).toContain("verify-receipt action-ledger-receipts.json");
});

it("never substitutes a loaded receipt for a missing sequence", () => {
  const html = show(
    Ledger,
    "receipt=29",
    empty,
    { receipts: [receipt] },
    { actions: [] },
    { receipts: [receipt] },
  );
  expect(html).toContain("Receipt 29 was not found");
  expect(html).not.toContain("View request");
});

it("keeps a remaining alert reachable without offering a pending review", () => {
  const html = show(Requests, "", { ...empty, actions: [{ ...action, policyViolation: true }] });
  expect(html).toContain("1 alert");
  expect(html).toContain("<h2>Alerts</h2>");
  expect(html).toContain("See in Activity");
  expect(html).not.toContain("Review next");
});

it("labels unavailable request dates", () => {
  const undated = { ...action, createdAt: "", expiresAt: "", status: "pending_approval" as const };
  const html = show(Requests, "", { ...empty, actions: [undated] });
  expect(html).not.toMatch(/NaN|Invalid Date/);
  expect(html).toContain('data-phone="value">-</td>');
});
it("keeps the API acronym in the empty heading", () => {
  expect(show(Agents, "")).toContain("No keys yet. Create a key to connect an agent.");
});

it("distinguishes missing Brief data from returned empty groups", () => {
  const partial = show(Brief, "", empty, { counts: {}, notableDecisions: [] });
  expect(partial).not.toContain("0 marked needs change");
  expect(partial).not.toContain("No agent work yet");
  expect(partial.match(/>-</g)).toHaveLength(2);
  const complete = show(Brief, "", empty, {
    counts: {},
    feedbackCounts: {},
    policyViolations: 0,
    autonomyRollup: [],
    notableDecisions: [],
  });
  expect(complete).toContain("0 marked needs change");
  expect(complete).toContain("No agent work yet");
});

it("identifies the approval receipt and the store supplied for that action", () => {
  const html = show(
    Ledger,
    "receipt=2",
    empty,
    {
      receipts: [receipt, { ...receipt, id: "two", seq: 2, verb: "action.succeeded" }],
      verification: { count: 2, headSeq: 2, ok: true },
    },
    { actions: [{ ...action, input: { storeName: "South" } }] },
  );
  const panel = html.split("<aside>")[1];
  expect(panel).toContain("Sam Jones, receipt 1");
  expect(panel).toContain("South");
});

it("only calls a receipt unchanged inside a successful check", () => {
  const html = show(
    Ledger,
    "receipt=1",
    empty,
    { receipts: [receipt], verification: { ok: true, headSeq: 0, count: 0 } },
    { actions: [] },
  );
  expect(html).toContain("Not checked");
  expect(html).not.toContain("Unchanged");
});
function isDisabled(html: string | undefined, control: RegExp) {
  if (html === undefined) throw new Error("Missing feedback panel");
  const attributes = html.match(control)?.[1];
  if (attributes === undefined) throw new Error("Missing feedback control");
  const names = attributes
    .replace(/="[^"]*"/g, "")
    .trim()
    .split(/\s+/);
  return names.includes("disabled");
}

function feedbackPanel(role: string) {
  function WithRole() {
    const state = useWorkspace();
    return (
      <Workspace.Provider value={{ ...state, org: { ...state.org, role } }}>
        <Activity />
      </Workspace.Provider>
    );
  }
  const feedback = [{ actionId: action.id, signal: "reinforce", note: "Confirmed delivery" }];
  return show(
    WithRole,
    "action=order",
    empty,
    { actions: [action], feedback },
    { action, receipts: [receipt] },
  ).split("<aside>")[1];
}

it("viewer feedback shows the result and receipt without offering unsavable edits", () => {
  const panel = feedbackPanel("viewer");
  expect(panel).toContain("Refund received");
  expect(panel).toContain("Previous feedback · Good call · Confirmed delivery");
  expect(panel).toContain("View receipt 1");
  expect(panel).toContain("Only owners, administrators and approvers can save feedback.");
  expect(panel).toContain('data-unsaved="false"');
  expect(panel).not.toMatch(/<textarea|Reason, optional|Needs change/);
  expect(isDisabled(panel, /<button\b([^>]*)>Save<\/button>/)).toBe(true);
});

it.each(["owner", "admin", "approver"])("feedback editor remains available to %s", (role) => {
  const panel = feedbackPanel(role);
  expect(panel).toContain("Needs change");
  expect(panel).toContain("Reason, optional");
  expect(panel).toContain("<textarea");
  expect(panel).toContain("Up to 1,000 characters");
  expect(panel).not.toContain("Only owners");
  expect(isDisabled(panel, /<fieldset\b([^>]*)>/)).toBe(false);
  expect(isDisabled(panel, /<button\b([^>]*)>Save<\/button>/)).toBe(false);
});

it("links feedback to a returned receipt for the same action", () => {
  const html = show(
    Activity,
    "action=order",
    empty,
    { actions: [], feedback: [] },
    { action, receipts: [receipt] },
  );
  expect(html).toContain("View receipt 1");
  expect(html).toContain("/ledger?receipt=1");
});

const activityWithReceipt = (actionId: string, verb: string) =>
  show(Activity, "", empty, { actions: [action], feedback: [] }, null, [
    { ...receipt, actionId, verb },
  ]);
it("links completed activity only to its own completion receipt", () => {
  expect(activityWithReceipt("order", "action.succeeded")).toContain("/ledger?receipt=1");
  expect(activityWithReceipt("another", "action.succeeded")).not.toContain("/ledger?receipt=");
  expect(activityWithReceipt("order", "action.proposed")).not.toContain("/ledger?receipt=");
});
const decidedWithCheck = (hash: string, headSeq: number, ok: boolean, failedSeq = 1) =>
  show(
    Requests,
    "action=order",
    empty,
    { action, receipts: [receipt] },
    {
      receipts: [{ ...receipt, hash }],
      verification: {
        ok,
        headSeq,
        errors: ok ? [] : [{ seq: failedSeq, reason: "hash_mismatch" }],
      },
    },
  );
it("checks a decided receipt only when the verified event matches", () => {
  expect(decidedWithCheck(receipt.hash, 1, true)).toContain("Checked");
  expect(decidedWithCheck(receipt.hash, 0, true)).not.toContain("Checked");
  expect(decidedWithCheck("wrong", 1, true)).not.toContain("Checked");
  expect(decidedWithCheck(receipt.hash, 3, false, 3)).toContain("Chain check failed at receipt 3");
  expect(decidedWithCheck(receipt.hash, 1, false)).toContain("Check failed at receipt 1");
});

it("requests receipt verification and paging without URLSearchParams.size", async () => {
  const prototype = URLSearchParams.prototype;
  const size = Object.getOwnPropertyDescriptor(prototype, "size")!;
  const fetch = vi.fn(async () => Response.json({ receipts: [] }));
  vi.stubGlobal("fetch", fetch);
  try {
    Reflect.deleteProperty(prototype, "size");
    await cockpitApi.listReceipts("org", { afterSeq: 0, limit: 200, verify: true });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/receipts?afterSeq=0&limit=200&verify=true"),
      expect.anything(),
    );
  } finally {
    Object.defineProperty(prototype, "size", size);
    vi.unstubAllGlobals();
  }
});

it("replaces a repeated Brief headline with retry guidance but keeps specific errors", () => {
  const html = show(Brief, "", empty, new Error("Could not load brief."));
  expect(html).toContain("Could not load the Brief");
  expect(html).not.toContain("Could not load brief.");
  expect(html).toContain("Try again to see organization totals and recent decisions.");
  expect(show(Brief, "", empty, new Error("Check your organization."))).toContain(
    "Check your organization.",
  );
});

it("shows connection guidance once under the receipt load heading", () => {
  const html = show(
    Ledger,
    "",
    empty,
    new Error("Could not load this information. Check your connection and try again."),
  );
  expect(html).toContain("Could not load receipts");
  expect(html).toContain("Check your connection and try again.");
  expect(html).not.toContain("Could not load this information.");
});

it("labels today's completions and links back from an external action", () => {
  const recent = { ...action, id: "recent" };
  const html = show(
    Activity,
    "action=order",
    empty,
    { actions: [recent], feedback: [] },
    { action, receipts: [] },
    [
      {
        ...receipt,
        actionId: recent.id,
        verb: "action.succeeded",
        createdAt: new Date().toISOString(),
      },
    ],
  );
  expect(html).toContain("Done today");
  expect(html).toContain("Back to activity");
});

it("puts the permission before the current rule and shows reported changes after completion", () => {
  const pending = { ...action, status: "pending_approval", outcome: null };
  const html = show(
    Requests,
    "action=order",
    { ...empty, actions: [pending] },
    { action: pending, receipts: [] },
  );
  const permission = html.indexOf("Approval lets Service desk attempt this refund once");
  expect(permission).toBeGreaterThan(0);
  expect(permission).toBeLessThan(html.indexOf("A rule asks for a person."));
  const done = show(Requests, "action=order", empty, { action, receipts: [receipt] });
  expect(done).toMatch(/Changes<.*Refund received/);
});

it("keeps the completion receipt in the panel while detail loads", () => {
  const html = show(
    Activity,
    "action=order",
    empty,
    { actions: [action], feedback: [] },
    undefined,
    [{ ...receipt, verb: "action.succeeded" }],
  );
  expect(html).toContain("View receipt 1");
});

it.each([
  ["XYZ", "1005 XYZ in the smallest unit"],
  ["BAD!", "1005 BAD! in the smallest unit"],
  [null, "1005 in the smallest unit, currency not set"],
])("keeps raw units in the approval panel for %s", (currency, expected) => {
  const pending = {
    ...action,
    status: "pending_approval",
    amountCents: 1005,
    currency,
    outcome: null,
  };
  const html = show(
    Requests,
    "action=order",
    { ...empty, actions: [pending] },
    { action: pending, receipts: [] },
  );
  expect(html).toContain(expected);
  expect(html).not.toContain("10.05");
});

it("attributes a reported violation without implying the agent asked first", () => {
  const report = {
    ...action,
    status: "recorded",
    policyViolation: true,
    attestation: "agent_reported",
    policyReason: "kill_switch_active:org",
  };
  const html = show(Requests, "action=order", empty, {
    action: report,
    receipts: [
      {
        ...receipt,
        verb: "action.recorded",
        body: {
          policyViolation: true,
          policyReason: report.policyReason,
          outcomeStatus: "succeeded",
        },
      },
    ],
  });
  expect(html).toContain("Reported against a rule");
  expect(html).toContain("Agent says it succeeded");
  expect(html).toContain("Reported by");
  expect(html).not.toMatch(/Asked by|Service desk asked|Blocked by/);
});

it("shows a single use on the linked warrant event", () => {
  const html = show(Requests, "action=order", empty, {
    action,
    receipts: [{ ...receipt, verb: "action.warrant_issued" }],
  });
  expect(html).toMatch(/href="[^"]*ledger\?receipt=1[^"]*"[^>]*>[^]*?One use/);
});

it("shows elapsed time for working and failed requests", () => {
  const actions = ["executing", "failed"].map((status, i) => ({
    ...action,
    id: status,
    status,
    createdAt: new Date(Date.now() - (i ? 3600000 : 120000)).toISOString(),
  }));
  const html = show(Activity, "", empty, { actions, feedback: [] });
  expect(html).toContain(">2 min ago</time>");
  expect(html).toContain(">1 h ago</time>");
});

it("prints the date and time of a failure after a day", () => {
  const createdAt = new Date(Date.now() - 21 * 86400000).toISOString();
  const actions = [{ ...action, status: "failed", createdAt }];
  expect(show(Activity, "", empty, { actions, feedback: [] })).toContain(
    ">" + date(createdAt) + "</time>",
  );
});

it("offers separate agent and person activity alongside alerts", () => {
  const html = show(Activity, "", empty, { actions: [action], feedback: [] });
  for (const name of ["Agents", "People", "Alerts", "Asked first", "Seen only"])
    expect(html).toContain(">" + name + "<");
});

it("only adds the matching completion summary to a receipt", () => {
  function result(verb: string, linked = action) {
    return show(
      Ledger,
      "receipt=1",
      empty,
      { receipts: [{ ...receipt, verb }] },
      { actions: [linked] },
    ).split("<aside>")[1];
  }
  expect(result("action.succeeded")).toContain("Refund received");
  expect(result("action.succeeded", { ...action, payloadSha256: "d".repeat(64) })).not.toContain(
    "Refund received",
  );
  expect(result("action.succeeded", { ...action, id: "another" })).not.toContain("Refund received");
  expect(result("action.succeeded")).toContain("From the request (not checked with this receipt)");
  expect(result("action.approved")).not.toContain("Refund received");
  expect(result("action.succeeded", { ...action, orgId: "other" })).not.toContain(
    "Refund received",
  );
  expect(result("action.failed")).not.toContain("Refund received");
});

const searchControls = {
  policy: { version: 1, rules: [{ action: "cup.ship", mode: "require_approval" as const }] },
  activeSwitches: [],
  apiKeys: [],
};

it("partial search keeps recent actions and reports unavailable receipts", async () => {
  const go = vi.fn();
  const read = vi.fn(async (url: string) => {
    if (url.includes("/receipts?")) throw Error("offline");
    return Response.json({ actions: [action] });
  });
  vi.stubGlobal("fetch", read);
  try {
    const rows = await records("org", "cup", go, searchControls, undefined);
    expect(read).toHaveBeenCalledTimes(2);
    expect(rows.find((x) => x.group === "Actions")?.hint).toBe("Latest 100");
    const unavailable = rows.find((x) => x.label === "Receipts");
    expect(unavailable?.group).toBe("Unavailable");
    unavailable?.onSelect();
    expect(go).toHaveBeenCalledExactlyOnceWith("/ledger");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search keeps matching receipts, local rules and the loaded queue after a server failure", async () => {
  const go = vi.fn();
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(url, "https://example.org");
    calls.push(u.pathname + u.search);
    return u.pathname.endsWith("/actions")
      ? Response.json({ message: "temporary" }, { status: 503 })
      : Response.json({ receipts: [receipt] });
  });
  try {
    const rows = await records("org", "cup", go, searchControls, [
      { ...action, status: "pending_approval" },
    ]);
    expect(calls.toSorted()).toEqual([
      "/v1/orgs/org/actions?limit=100",
      "/v1/orgs/org/receipts?limit=200",
    ]);
    expect(rows.map((x) => x.group).toSorted()).toEqual([
      "Actions",
      "Receipts",
      "Rules",
      "Unavailable",
    ]);
    expect(rows.find((x) => x.group === "Actions")?.hint).toBe("Loaded queue");
    const missing = rows.find((x) => x.group === "Unavailable");
    expect(missing?.label).toBe("Recent actions");
    missing?.onSelect();
    expect(go).toHaveBeenCalledExactlyOnceWith("/requests");
    rows.find((x) => x.group === "Receipts")?.onSelect();
    expect(go).toHaveBeenLastCalledWith("/ledger?receipt=1");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search keeps the full scope hint and the freshest copy of a queued action", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ actions: [action], receipts: [] }));
  try {
    const rows = await records("org", "cup", vi.fn(), searchControls, [
      { ...action, summary: "Former cup" },
    ]);
    expect(rows.map((x) => x.group)).toEqual(["Actions", "Rules"]);
    expect(rows[0]?.hint).toBe("Queue + latest 100");
    expect(rows[0]?.label).toBe(action.summary);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search reports both outages even with no matches", async () => {
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 502 }));
  try {
    const rows = await records("org", "absent", vi.fn(), searchControls, []);
    expect(rows.map((x) => x.label)).toEqual(["Recent actions", "Receipts"]);
    expect(rows.every((x) => x.group === "Unavailable")).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search shows unavailable rules and keys when control data is missing", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ actions: [], receipts: [] }));
  try {
    const go = vi.fn();
    const rows = await records("org", "no match", go, undefined, []);
    expect(rows.map(({ group, label }) => [group, label])).toEqual([
      ["Unavailable", "Rules"],
      ["Unavailable", "Agents and keys"],
    ]);
    for (const row of rows) row.onSelect();
    expect(go.mock.calls).toEqual([["/rules"], ["/agents"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search names a missing approval queue and keeps available rules searchable", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ actions: [], receipts: [] }));
  try {
    const go = vi.fn();
    const rows = await records("org", "cup", go, searchControls, undefined);
    expect(rows.map(({ group }) => group)).toEqual(["Unavailable", "Rules"]);
    const missing = rows.find((row) => row.group === "Unavailable");
    expect(missing?.label).toBe("Approval queue");
    missing?.onSelect();
    expect(go).toHaveBeenCalledExactlyOnceWith("/requests");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("partial search keeps a successful empty lookup distinct from unavailable lists", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ actions: [], receipts: [] }));
  try {
    expect(await records("org", "no match", vi.fn(), searchControls, [])).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([401, 403, 404])("partial search still stops on an HTTP %i response", async (status) => {
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("/actions?")
      ? Response.json({ actions: [action] })
      : Response.json({}, { status }),
  );
  try {
    await expect(records("org", "cup", vi.fn(), undefined, [action])).rejects.toMatchObject({
      status,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("pause identity uses one display name in the heading and explanation and keeps the exact target", () => {
  const confirm = vi
    .spyOn(workspace, "Confirm")
    .mockImplementation(({ title, children, details }) => (
      <aside>
        <h2>{title}</h2>
        {children}
        {details}
      </aside>
    ));
  try {
    const markup = show(Stops, "pause=desk", { ...empty, actions: [action] });
    expect(markup).toContain("Pause Service desk?");
    expect(markup).toContain("Only Service desk will be paused.");
    expect(markup).toContain("For developers");
    expect(markup).toContain("<code>desk</code>");
    const other = { ...action, agentId: "second" };
    const ambiguous = show(Stops, "pause=desk", { ...empty, actions: [action, other] });
    expect(ambiguous).toContain("Pause Service desk · desk?");
    expect(ambiguous).toContain("Only Service desk · desk will be paused.");
  } finally {
    confirm.mockRestore();
  }
});
