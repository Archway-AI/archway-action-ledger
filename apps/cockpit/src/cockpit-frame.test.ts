import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CockpitFrame } from "./components/cockpit-frame";

const place = vi.hoisted(() => ({ pathname: "/sign-in" }));
vi.mock("next/navigation", () => ({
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

it("names the open page once and marks it in the menu", () => {
  const html = firstPaint("/ledger");
  expect([...html.matchAll(/<h1[^>]*>([^<]*)/g)].map((match) => match[1])).toEqual(["Receipts"]);
  expect(html).toMatch(
    /<a[^>]*href="\/ledger"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/ledger"/,
  );
});
