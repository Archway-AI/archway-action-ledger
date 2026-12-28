import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CockpitFrame, OrganizationPage } from "./components/cockpit-frame";

const place = vi.hoisted(() => ({ pathname: "/sign-in" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("org=unavailable&receipt=1"),
  usePathname: () => place.pathname,
  useRouter: () => ({ push: () => {} }),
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
