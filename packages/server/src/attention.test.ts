import { ARCHWAY_API_VERSION, ARCHWAY_VERSION_HEADER } from "@archwayai/action-ledger-core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import type { ActionLedgerAuth, AgentPrincipal } from "./auth.ts";
import type { ActionLedgerService, AttentionSummary } from "./service.ts";

interface StubAction {
  readonly orgId: string;
  readonly status:
    "pending_approval" | "approved" | "denied" | "executing" | "succeeded" | "failed" | "expired";
  readonly expiresAt: string;
}

function createHarness(options: {
  readonly keys?: Readonly<Record<string, AgentPrincipal>>;
  readonly actions?: readonly StubAction[];
  readonly nowIso?: string;
}) {
  const nowIso = options.nowIso ?? "2026-12-23T17:00:00.000Z";
  const nowMs = Date.parse(nowIso);
  const actions = options.actions ?? [];
  const keys = options.keys ?? {};

  const getAttentionSummary = vi.fn(async (orgId: string): Promise<AttentionSummary> => {
    const pendingCount = actions.filter(
      (a) =>
        a.orgId === orgId && a.status === "pending_approval" && Date.parse(a.expiresAt) > nowMs,
    ).length;
    return { orgId, pendingCount, generatedAt: nowIso };
  });

  const auth = {
    handler: vi.fn(async () => new Response("not found", { status: 404 })),
    resolveHuman: vi.fn(async () => null),
    resolveAgent: vi.fn(async (headers: Headers) => {
      const header = headers.get("authorization") ?? "";
      const match = /^Bearer\s+(.+)$/.exec(header.trim());
      if (!match?.[1]) return null;
      return keys[match[1]] ?? null;
    }),
    signUpEmail: vi.fn(async () => ({ user: { id: "usr_stub" } })),
  } as unknown as ActionLedgerAuth;

  const service = {
    getAttentionSummary,
  } as unknown as ActionLedgerService;

  const app = createApp({
    auth,
    service,
    origin: "http://localhost:4100",
    cockpitOrigin: "http://localhost:4101",
  });

  return { app, getAttentionSummary };
}

const ORG_A_KEY = "al_live_orga_read_key_1234567890";
const ORG_B_KEY = "al_live_orgb_read_key_1234567890";
const NO_READ_SCOPE_KEY = "al_live_orga_write_only_1234567890";

const DEFAULT_KEYS: Readonly<Record<string, AgentPrincipal>> = {
  [ORG_A_KEY]: {
    kind: "agent",
    keyId: "key_a",
    orgId: "org_a",
    agentId: "agt_a",
    name: "Org A Reader",
    scopes: ["actions:read"],
  },
  [ORG_B_KEY]: {
    kind: "agent",
    keyId: "key_b",
    orgId: "org_b",
    agentId: "agt_b",
    name: "Org B Reader",
    scopes: ["actions:read", "actions:write"],
  },
  [NO_READ_SCOPE_KEY]: {
    kind: "agent",
    keyId: "key_no_read",
    orgId: "org_a",
    agentId: "agt_a",
    name: "Org A No Read",
    scopes: ["actions:write", "receipts:read"],
  },
};

describe("GET /v1/attention", () => {
  it("returns 401 when unauthenticated or when using a cookie instead of an agent Bearer key", async () => {
    const { app, getAttentionSummary } = createHarness({ keys: DEFAULT_KEYS });

    const missing = await app.request("/v1/attention");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(missing.headers.get(ARCHWAY_VERSION_HEADER)).toBe(ARCHWAY_API_VERSION);
    expect(((await missing.json()) as { code: string }).code).toBe("invalid_api_key");

    const unknown = await app.request("/v1/attention", {
      headers: { authorization: "Bearer al_live_unknown_key_1234567890" },
    });
    expect(unknown.status).toBe(401);

    const cookieOnly = await app.request("/v1/attention", {
      headers: { cookie: "better-auth.session_token=human-session" },
    });
    expect(cookieOnly.status).toBe(401);
    expect(getAttentionSummary).not.toHaveBeenCalled();
  });

  it("returns 403 when the API key lacks actions:read scope", async () => {
    const { app, getAttentionSummary } = createHarness({ keys: DEFAULT_KEYS });

    const res = await app.request("/v1/attention", {
      headers: { authorization: `Bearer ${NO_READ_SCOPE_KEY}` },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { code: string }).code).toBe("insufficient_scope");
    expect(getAttentionSummary).not.toHaveBeenCalled();
  });

  it("refuses orgId and org_id query parameters so callers cannot request another tenant", async () => {
    const { app, getAttentionSummary } = createHarness({ keys: DEFAULT_KEYS });

    for (const qs of ["?orgId=org_b", "?orgId=org_a", "?org_id=org_b"]) {
      const res = await app.request(`/v1/attention${qs}`, {
        headers: { authorization: `Bearer ${ORG_A_KEY}` },
      });
      expect(res.status, qs).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("validation_error");
    }
    expect(getAttentionSummary).not.toHaveBeenCalled();
  });

  it("returns pendingCount: 0 when the org has no pending actions", async () => {
    const { app, getAttentionSummary } = createHarness({
      keys: DEFAULT_KEYS,
      actions: [
        { orgId: "org_b", status: "pending_approval", expiresAt: "2026-12-23T18:00:00.000Z" },
      ],
    });

    const res = await app.request("/v1/attention", {
      headers: { authorization: `Bearer ${ORG_A_KEY}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get(ARCHWAY_VERSION_HEADER)).toBe(ARCHWAY_API_VERSION);
    expect(await res.json()).toEqual({
      orgId: "org_a",
      pendingCount: 0,
      generatedAt: "2026-12-23T17:00:00.000Z",
    });
    expect(getAttentionSummary).toHaveBeenCalledTimes(1);
    expect(getAttentionSummary).toHaveBeenCalledWith("org_a");
  });

  it("counts only non-expired pending_approval actions belonging to agent.orgId", async () => {
    const { app } = createHarness({
      keys: DEFAULT_KEYS,
      actions: [
        { orgId: "org_a", status: "pending_approval", expiresAt: "2026-12-23T18:00:00.000Z" },
        { orgId: "org_a", status: "pending_approval", expiresAt: "2026-12-23T19:00:00.000Z" },
        { orgId: "org_a", status: "pending_approval", expiresAt: "2026-12-23T16:59:59.000Z" },
        { orgId: "org_a", status: "approved", expiresAt: "2026-12-23T18:00:00.000Z" },
        { orgId: "org_a", status: "denied", expiresAt: "2026-12-23T18:00:00.000Z" },
        { orgId: "org_a", status: "succeeded", expiresAt: "2026-12-23T18:00:00.000Z" },
        { orgId: "org_b", status: "pending_approval", expiresAt: "2026-12-23T18:00:00.000Z" },
      ],
    });

    const resA = await app.request("/v1/attention", {
      headers: { authorization: `Bearer ${ORG_A_KEY}` },
    });
    expect(resA.status).toBe(200);
    expect(await resA.json()).toEqual({
      orgId: "org_a",
      pendingCount: 2,
      generatedAt: "2026-12-23T17:00:00.000Z",
    });

    const resB = await app.request("/v1/attention", {
      headers: { authorization: `Bearer ${ORG_B_KEY}` },
    });
    expect(resB.status).toBe(200);
    expect(await resB.json()).toEqual({
      orgId: "org_b",
      pendingCount: 1,
      generatedAt: "2026-12-23T17:00:00.000Z",
    });
  });

  it("documents /v1/attention in /v1/openapi.json", async () => {
    const { app } = createHarness({ keys: DEFAULT_KEYS });
    const res = await app.request("/v1/openapi.json");
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, { get?: { summary?: string } }> };
    expect(spec.paths["/v1/attention"]?.get?.summary).toBeTruthy();
  });
});
