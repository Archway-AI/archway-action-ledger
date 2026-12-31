import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Agents from "./app/agents/page";
import Stops from "./app/stops/page";
import Rules from "./app/rules/page";
import { Workspace } from "./components/workspace";
import type { ControlsResponse } from "./lib/api";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
const controls: ControlsResponse = {
  policy: {
    version: 3,
    rules: [
      {
        action: "inventory.*",
        mode: "auto",
        minRisk: "high",
        dailyCapCents: 200,
        maxAmountCents: 120,
        hardDenyOverCap: true,
      },
    ],
  },
  activeSwitches: [],
  apiKeys: [
    {
      id: "k1",
      name: "Catalog reader",
      prefix: "test",
      agentId: "stock",
      createdAt: "2025-04-05T10:30:00Z",
      revokedAt: null,
    },
  ],
};
function show(Page: typeof Agents, role = "owner", data = controls) {
  const resource = { issue: undefined, error: "", refresh: async () => {} };
  return renderToStaticMarkup(
    <Workspace.Provider
      value={{
        orgLabel: "test · Test",
        org: { id: "org", name: "Test", slug: "test", role },
        controls: { ...resource, data },
        requests: { ...resource, data: undefined },
      }}
    >
      <Page />
    </Workspace.Provider>,
  );
}
it("names the selected membership in the key access warning", () => {
  expect(show(Agents)).toContain("test · Test");
});
it("keeps the complete rule alongside its two limits and exception", () => {
  const html = show(Rules);
  expect(html).toContain("120 in the smallest unit each");
  expect(html).toContain("200 daily for the whole organization, currency not set");
  expect(html).toContain("Block above");
  expect(html).toContain("hardDenyOverCap");
  expect(html).toContain("minRisk");
  expect(show(Rules, "viewer")).toContain("readOnly");
});
it("requires a reason and offers only release for an active organization stop", () => {
  expect(show(Stops)).toMatch(/<button[^>]*disabled[^>]*>Pause all agents/);
  const html = show(Stops, "admin", {
    ...controls,
    activeSwitches: [{ id: "stop", scope: "org", reason: "Investigating", target: null }],
  });
  expect(html).toContain("Investigating");
  expect(html).toContain("Resume");
  expect(html).not.toContain("Pause all agents");
  expect(show(Stops, "approver")).not.toContain("Pause all agents");
});
it("shows the key to a viewer and reserves management for administrators", () => {
  expect(show(Agents)).toContain("Revoke");
  expect(show(Agents)).toContain("Create key");
  const html = show(Agents, "viewer");
  expect(html).toContain("Catalog reader");
  expect(html).not.toContain("Revoke");
  expect(html).not.toContain("Create key");
});
