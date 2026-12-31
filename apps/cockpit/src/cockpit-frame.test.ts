import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { cockpitApi } from "./lib/api";
import HomePage from "./app/page";
import {
  choiceQuery,
  membershipLabels,
  resolveSelectedOrgId,
  withOrgParam,
} from "./lib/org-selection";
import { CockpitFrame, OrganizationPage } from "./components/cockpit-frame";

const place = vi.hoisted(() => ({
  pathname: "/sign-in",
  query: "org=unavailable&receipt=1",
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
  useSearchParams: () => new URLSearchParams(place.query),
  usePathname: () => place.pathname,
  useRouter: () => ({ push: place.push }),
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
  expect(html).toContain("The page");
  expect(html).not.toContain("<nav");
});

it("names the open page once while hiding navigation until account load", () => {
  const html = firstPaint("/ledger");
  expect([...html.matchAll(/<h1[^>]*>([^<]*)/g)].map((match) => match[1])).toEqual(["Receipts"]);
  expect(html).toContain('data-nav="empty"');
  expect(html).not.toContain('href="/ledger"');
});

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
    const choice = choiceQuery(new URLSearchParams(query));
    expect("/sign-in" + choice).toBe("/sign-in?chooseOrg=1");
    expect("/requests" + choiceQuery(new URLSearchParams(choice))).toBe("/requests?chooseOrg=1");
  }
  expect(choiceQuery(new URLSearchParams("org=fieldwork"))).toBe("");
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
      choose: !!choiceQuery(params),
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
  ["chooseOrg=1", "/sign-in?chooseOrg=1"],
  ["org_id=fieldwork&org=local", "/sign-in?chooseOrg=1"],
  ["org=local", "/sign-in"],
])("preserves the organization choice on sign-out from %s", async (query, expected) => {
  const original = place.query;
  const signOut = vi.spyOn(cockpitApi, "signOut").mockResolvedValue({ success: true });
  let leave!: () => Promise<void>;
  function FrameProbe() {
    const frame = CockpitFrame({ children: null });
    leave = frame.props.onSignOut;
    return frame;
  }
  try {
    place.pathname = "/requests";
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
