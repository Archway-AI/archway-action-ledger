import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, cockpitApi } from "./lib/api";
import HomePage from "./app/page";
import * as search from "./components/search";
import {
  entryPaths,
  membershipLabels,
  resolveSelectedOrgId,
  withOrgParam,
} from "./lib/org-selection";
import { CockpitFrame, OrganizationPage } from "./components/cockpit-frame";

const place = vi.hoisted(() => ({
  pathname: "/sign-in",
  query: "org=unavailable&receipt=1",
  push: vi.fn(),
  replace: vi.fn(),
  mount: [] as (() => void | (() => void))[],
  accountEffect: undefined as (() => void | (() => void)) | undefined,
}));
// Static rendering skips effects. Run just the frame's account read with a synthetic reply.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
    if (deps?.length === 0) place.mount.push(effect);
    if (deps?.includes("/sign-in")) place.accountEffect = effect;
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
  useSearchParams: () => new URLSearchParams(place.query),
  usePathname: () => place.pathname,
  useRouter: () => ({ push: place.push, replace: place.replace }),
}));

const firstPaint = (pathname: string) => {
  place.pathname = pathname;
  return renderToStaticMarkup(
    createElement(CockpitFrame, null, createElement("p", null, "The page")),
  );
};

it("offers the dark mode on the sign-in page, without the menu", () => {
  const html = firstPaint("/sign-in");
  expect(html).toMatch(/<button[^>]*>Use dark mode<\/button>/);
  expect(html).toContain("Loading account");
  expect(html).not.toContain("The page");
  expect(html).not.toContain("<nav");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  place.query = "org=unavailable&receipt=1";
  place.replace.mockClear();
  place.mount.length = 0;
  place.accountEffect = undefined;
});

const account = { user: { userId: "self", name: "Sam", email: "sam@example.org" }, orgs: [] };

it.each([
  ["", "/requests"],
  ["chooseOrg=activity&org=old&action=5", "/activity?chooseOrg=activity"],
  ["chooseOrg=unknown", "/requests?chooseOrg=1"],
  ["org_id=fieldwork&org=other", "/requests?chooseOrg=1"],
  ["chooseOrg=1", "/requests?chooseOrg=1"],
])("returns a signed-in visitor once from /sign-in?%s", async (query, destination) => {
  vi.useFakeTimers();
  const me = vi.spyOn(cockpitApi, "me").mockResolvedValue(account);
  place.query = query;
  expect(firstPaint("/sign-in")).not.toContain("The page");
  const leave = place.accountEffect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(me).toHaveBeenCalledTimes(1);
  expect(place.replace).toHaveBeenCalledExactlyOnceWith(destination);
  leave?.();
});

it("continues to Activity when the saved theme is unavailable", async () => {
  vi.useFakeTimers();
  const me = vi.spyOn(cockpitApi, "me").mockResolvedValue(account);
  const media = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("window", {
    get sessionStorage() {
      throw new Error("Preferences unavailable");
    },
    matchMedia: () => media,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  place.query = "chooseOrg=activity";
  expect(firstPaint("/sign-in")).toContain("Loading account");
  const cleanup = place.mount.map((start) => start());
  const leave = place.accountEffect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(me).toHaveBeenCalledTimes(1);
  expect(place.replace).toHaveBeenCalledExactlyOnceWith("/activity?chooseOrg=activity");
  expect(media.addEventListener).toHaveBeenCalledOnce();
  leave?.();
  cleanup.forEach((stop) => stop?.());
  expect(media.removeEventListener).toHaveBeenCalledOnce();
});

it("keeps the OAuth error and form available without redirecting", () => {
  const me = vi.spyOn(cockpitApi, "me").mockResolvedValue(account);
  place.query = "error=access_denied&chooseOrg=1";
  expect(firstPaint("/sign-in")).toContain("The page");
  place.accountEffect!();
  expect(me).not.toHaveBeenCalled();
  expect(place.replace).not.toHaveBeenCalled();
});

it("never redirects a signed-out visitor", async () => {
  vi.useFakeTimers();
  vi.spyOn(cockpitApi, "me").mockRejectedValue(new ApiError(401, "signed_out", "Signed out"));
  firstPaint("/sign-in");
  const leave = place.accountEffect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(place.replace).not.toHaveBeenCalled();
  leave?.();
});

it.each(["leave", "timeout"])("ignores a late signed-in answer after %s", async (reason) => {
  vi.useFakeTimers();
  let resolve!: (value: typeof account) => void;
  const pending = new Promise<typeof account>((done) => {
    resolve = done;
  });
  vi.spyOn(cockpitApi, "me").mockReturnValue(pending);
  firstPaint("/sign-in");
  const leave = place.accountEffect!();
  if (reason === "leave") leave?.();
  else await vi.advanceTimersByTimeAsync(5000);
  resolve(account);
  await vi.advanceTimersByTimeAsync(0);
  expect(place.replace).not.toHaveBeenCalled();
  leave?.();
});

it.each([
  ["/ledger", "org=first&receipt=5&filter=open", "/ledger?org=second&filter=open"],
  ["/activity", "chooseOrg=1&org=first&action=abc", "/activity?org=second"],
  ["/activity", "org_id=first&receipt=5", "/activity?org=second"],
  ["/activity", "org=first&agent=desk", "/activity?org=second"],
  ["/requests", "org_id=first&action=abc", "/requests?org=second"],
])("changes membership once on %s?%s and drops the previous record", (path, query, expected) => {
  place.pathname = path;
  place.query = query;
  let choose!: (id: string) => void;
  function FrameProbe() {
    const frame = CockpitFrame({ children: null });
    choose = frame.props.onSelectOrg;
    return frame;
  }
  renderToStaticMarkup(createElement(FrameProbe));
  const replaceState = vi.fn();
  vi.stubGlobal("window", {
    location: { search: "?" + place.query },
    history: { replaceState },
    dispatchEvent: () => true,
  });
  choose("second");
  expect(place.replace).toHaveBeenCalledExactlyOnceWith(expected);
  expect(replaceState).not.toHaveBeenCalled();
});

const memberships = [
  { id: "first", slug: "north", name: "Fieldwork", role: "member" },
  { id: "second", slug: "south", name: "Fieldwork", role: "member" },
  { id: "third", slug: "west", name: "West Coast", role: "owner" },
];

function searchFrame(orgs = memberships, org = orgs[0]) {
  place.pathname = "/activity";
  place.query = "org=first&agent=old&filter=open";
  const records = vi.spyOn(search, "records").mockResolvedValue([]);
  type Item = { label: string; onSelect: () => void };
  let items!: Item[];
  let find!: (query: string) => Promise<(Item & { group: string })[]>;
  function FrameProbe() {
    const frame = CockpitFrame({ children: null });
    const view = frame.type({
      ...frame.props,
      orgs,
      org,
      labels: membershipLabels(orgs),
      user: account.user,
      userLabel: account.user.name,
    });
    items = view.props.account.items;
    find = view.props.search?.onSearchApp;
    return null;
  }
  renderToStaticMarkup(createElement(FrameProbe));
  return { items, find, records };
}

it("organization search offers only other memberships using the account menu actions", async () => {
  const { items, find, records } = searchFrame();
  for (const query of [
    "switch organization",
    "change organization",
    " SWITCH  Org ",
    "change org",
  ]) {
    const matches = await find(query);
    expect(matches.map((row) => row.label)).toEqual([
      "Switch to south · Fieldwork",
      "Switch to West Coast · west",
    ]);
    expect(matches.every((row) => row.group === "Organizations")).toBe(true);
    expect(matches.map((row) => row.onSelect)).toEqual(
      items.slice(0, 2).map((row) => row.onSelect),
    );
  }
  expect(records).not.toHaveBeenCalled();
  expect(place.replace).not.toHaveBeenCalled();
});

it("organization search waits for the leave guard before clearing the previous record", async () => {
  const { find } = searchFrame();
  const [choice] = await find("switch org");
  const dispatchEvent = vi.fn((event: CustomEvent<() => void>) => {
    event.preventDefault();
    return !event.defaultPrevented;
  });
  vi.stubGlobal("window", { location: { search: "?" + place.query }, dispatchEvent });
  choice!.onSelect();
  expect(dispatchEvent).toHaveBeenCalledOnce();
  const event = dispatchEvent.mock.calls[0]![0];
  expect(event.type).toBe("cockpit:leave");
  expect(place.replace).not.toHaveBeenCalled();
  event.detail();
  expect(place.replace).toHaveBeenCalledExactlyOnceWith("/activity?org=second&filter=open");
});

it("organization search preserves empty and ordinary queries and the selected scope", async () => {
  const { find, records } = searchFrame();
  expect((await find("")).map((row) => row.label)).toEqual(["Review approvals", "Check receipts"]);
  expect(records).not.toHaveBeenCalled();
  for (const query of [
    "organization",
    "change organization settings",
    "switch org south",
    "south",
  ]) {
    expect(await find(query)).toEqual([]);
    expect(records.mock.lastCall?.slice(0, 2)).toEqual(["first", query]);
  }
});

it("organization search leaves single membership record searches and missing scope unchanged", async () => {
  const { find, records } = searchFrame(memberships.slice(0, 1));
  expect(await find("switch organization")).toEqual([]);
  expect(records).toHaveBeenCalledOnce();
  expect(searchFrame([]).find).toBeUndefined();
});

function expectNoWorkspace(html: string) {
  expect(html).not.toContain('aria-label="Open menu"');
  expect(html).not.toContain('aria-label="Account,');
  expect(html).not.toContain('data-part="org"');
  expect(html).not.toContain("Search Action Ledger");
  expect(html).not.toContain("<nav");
}

it.each([
  ["/ledger", "Receipts"],
  ["/requests", "Approvals"],
])(
  "workspace entry names %s once without an empty phone menu while loading",
  (pathname, heading) => {
    const html = firstPaint(pathname);
    expect([...html.matchAll(/<h1[^>]*>([^<]*)/g)].map((match) => match[1])).toEqual([heading]);
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading account");
    expect(html).not.toContain('href="/ledger"');
    expect(html).not.toContain("The page");
    expectNoWorkspace(html);
  },
);

function RecoveryFrame() {
  const frame = CockpitFrame({ children: null });
  return createElement(frame.type, { ...frame.props, signedOut: true }, "Recovery actions");
}

it("workspace entry shows recovery content without the navigation when signed out", () => {
  place.pathname = "/requests";
  const html = renderToStaticMarkup(createElement(RecoveryFrame));
  expectNoWorkspace(html);
  expect(html).toContain("Recovery actions");
  expect(html).not.toContain("Loading account");
});

it.each([false, true])(
  "workspace entry restores Account after verification, organization selected %s",
  (selected) => {
    place.pathname = "/requests";
    place.query = selected ? "org=first" : "chooseOrg=1";
    function FrameProbe() {
      const frame = CockpitFrame({ children: null });
      return createElement(
        frame.type,
        {
          ...frame.props,
          user: account.user,
          userLabel: account.user.name,
          orgs: memberships,
          org: selected ? memberships[0] : undefined,
          labels: membershipLabels(memberships),
        },
        selected ? "The page" : "Choose an organization",
      );
    }
    const html = renderToStaticMarkup(createElement(FrameProbe));
    expect(html).toContain('aria-label="Account, Sam"');
    if (selected) {
      expect(html).toContain("The page");
      expect(html).toContain("north · Fieldwork");
      expect(html).toContain('aria-label="Open menu"');
      expect(html).toContain('href="/ledger?org=first"');
    } else {
      expect(html).toContain("Choose an organization");
      expect(html).not.toContain('data-part="org"');
      expect(html).not.toContain("Search Action Ledger");
    }
  },
);

it("does not show the same receipt number from a fallback membership", () => {
  const org = { id: "local", slug: "local", name: "Local", role: "owner" };
  const html = renderToStaticMarkup(
    createElement(OrganizationPage, { org, children: "Receipt 1" }),
  );
  expect(html).toContain("Organization unavailable");
  expect(html).not.toContain("Receipt 1");
});

it("keeps identity loading distinct from a denied membership", () => {
  const html = firstPaint("/requests");
  expect(html).toContain("Loading account");
  expect(html).not.toContain("Search Action Ledger");
  expect(html).not.toContain("Ask an administrator");
});

it("carries the need to choose through landing and sign-in without forwarding Console IDs", async () => {
  for (const org_id of ["fieldwork", "", ["fieldwork", "other"]]) {
    await expect(
      HomePage({ searchParams: Promise.resolve({ org_id, org: "local" }) }),
    ).rejects.toThrow(/^\/requests\?chooseOrg=1$/);
  }
  for (const query of ["org_id=fieldwork", "chooseOrg=1", "org_id=x&org=local"]) {
    const { signInHref, choice } = entryPaths(new URLSearchParams(query));
    expect(signInHref).toBe("/sign-in?chooseOrg=1");
    const next = entryPaths(new URLSearchParams(choice));
    expect(next.page + next.choice).toBe("/requests?chooseOrg=1");
  }
  expect(entryPaths(new URLSearchParams("org=fieldwork"), "/activity").choice).toBe("");
  await expect(HomePage({ searchParams: Promise.resolve({ org: "local" }) })).rejects.toThrow(
    /^\/requests\?org=local$/,
  );
  await expect(HomePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/^\/requests$/);
});

it("distinguishes matching organization names before and after switching", () => {
  const north = { id: "a", slug: "north", name: "Fieldwork Group", role: "member" };
  const south = { id: "b", slug: "south", name: " FIELDWORK  GROUP ", role: "owner" };
  const west = { id: "c", slug: "west", name: "West Coast", role: "member" };
  const unnamed = { id: "d", slug: "east", name: " ", role: "member" };
  const labels = membershipLabels([north, south, west, unnamed]);
  expect(labels(north).title).toBe("north · Fieldwork Group");
  expect(labels(south).option).toBe("south · FIELDWORK  GROUP");
  expect(labels(west)).toEqual({ title: "West Coast", option: "West Coast · west" });
  expect(labels(unnamed)).toEqual({ title: "east", option: "east" });
  const east = { ...north, name: "East" };
  expect(membershipLabels([unnamed, east])(east).title).toBe("north · East");
  expect(membershipLabels([north])(north).title).toBe("Fieldwork Group");
});

it("does not use Console identifiers, a stored choice or the first membership before explicit selection", () => {
  const orgs = [
    { id: "local", slug: "fieldwork", name: "First", role: "owner" },
    { id: "fieldwork", slug: "second", name: "Second", role: "member" },
  ];
  for (const query of ["org_id=fieldwork", "org_id=fieldwork&org=local", "chooseOrg=1"]) {
    const params = new URLSearchParams(query);
    const options = {
      choose: !!entryPaths(params).choice,
      queryOrg: params.get("org"),
      storedOrg: "local",
    };
    expect(resolveSelectedOrgId(orgs, options)).toBeNull();
    expect(resolveSelectedOrgId(orgs.slice(0, 1), options)).toBeNull();
  }
  const selected = new URL(withOrgParam("/requests", "fieldwork"), "https://example.test");
  expect(resolveSelectedOrgId(orgs, { queryOrg: selected.searchParams.get("org") })).toBe(
    "fieldwork",
  );
  expect(resolveSelectedOrgId(orgs, { queryOrg: "second" })).toBe("fieldwork");
});

it.each([
  ["/requests", "chooseOrg=1", "/sign-in?chooseOrg=1"],
  ["/requests", "org_id=fieldwork&org=local", "/sign-in?chooseOrg=1"],
  ["/requests", "org=local", "/sign-in"],
  ["/activity", "org=local&receipt=5", "/sign-in?chooseOrg=activity"],
  ["/activity", "org_id=first", "/sign-in?chooseOrg=activity"],
])("preserves the organization choice on sign-out from %s?%s", async (path, query, expected) => {
  const original = place.query;
  const signOut = vi.spyOn(cockpitApi, "signOut").mockResolvedValue({ success: true });
  let leave!: () => Promise<void>;
  function FrameProbe() {
    const frame = CockpitFrame({ children: null });
    leave = frame.props.onSignOut;
    return frame;
  }
  try {
    place.pathname = path;
    place.query = query;
    renderToStaticMarkup(createElement(FrameProbe));
    await leave();
    expect(place.push).toHaveBeenCalledExactlyOnceWith(expected);
  } finally {
    signOut.mockRestore();
    place.query = original;
    place.push.mockClear();
  }
});
