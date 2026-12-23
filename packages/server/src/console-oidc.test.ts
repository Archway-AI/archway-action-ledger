import {
  createHmac,
  generateKeyPairSync,
  sign,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { createHumanAuthResolver, type ActionLedgerAuth, type HumanPrincipal } from "./auth.ts";
import {
  checkConsoleOidcOrgScope,
  createConsoleOidcVerifier,
  extractBearerToken,
  hasBetterAuthSessionCookie,
  parseConsoleOidcOrgMapJson,
  readConsoleOidcConfigFromEnv,
  type ConsoleOidcConfig,
} from "./console-oidc.ts";
import { ServiceError, type ActionLedgerService } from "./service.ts";

const ISSUER = "https://console.example.com";
const AUDIENCE = "https://ledger.example.com";
const COCKPIT_ORIGIN = "https://cockpit.example.com";

const rsaKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaJwk: JsonWebKey = {
  ...(rsaKey.publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "rsa-key-1",
  use: "sig",
  alg: "RS256",
};

const rsaKey2 = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaJwk2: JsonWebKey = {
  ...(rsaKey2.publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "rsa-key-2",
  use: "sig",
  alg: "RS256",
};

const weakRsaKey = generateKeyPairSync("rsa", { modulusLength: 1024 });
const weakRsaJwk: JsonWebKey = {
  ...(weakRsaKey.publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "rsa-weak-1",
  use: "sig",
  alg: "RS256",
};

const ecKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecJwk: JsonWebKey = {
  ...(ecKey.publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "ec-key-1",
  use: "sig",
  alg: "ES256",
};

const edKey = generateKeyPairSync("ed25519");
const edJwk: JsonWebKey = {
  ...(edKey.publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "ed-key-1",
  use: "sig",
  alg: "EdDSA",
};

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString("base64url");
}

function signJwt(
  payload: Record<string, unknown>,
  opts: {
    alg?: string;
    kid?: string;
    typ?: string | null;
    extraHeader?: Record<string, unknown>;
    privateKey?: KeyObject;
    hmacSecret?: string | Buffer;
  } = {},
): string {
  const alg = opts.alg ?? "RS256";
  const header: Record<string, unknown> = {
    alg,
    ...(opts.kid !== undefined ? { kid: opts.kid } : { kid: "rsa-key-1" }),
    ...(opts.typ === null ? {} : { typ: opts.typ ?? "at+jwt" }),
    ...opts.extraHeader,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;

  let sig: Buffer;
  if (alg === "none") {
    sig = Buffer.alloc(0);
  } else if (alg.startsWith("HS")) {
    const hashAlg = alg === "HS512" ? "sha512" : alg === "HS384" ? "sha384" : "sha256";
    sig = createHmac(hashAlg, opts.hmacSecret ?? "shared-secret")
      .update(signingInput, "ascii")
      .digest();
  } else if (alg === "ES256") {
    sig = sign("sha256", Buffer.from(signingInput, "ascii"), {
      key: opts.privateKey ?? ecKey.privateKey,
      dsaEncoding: "ieee-p1363",
    });
  } else if (alg === "EdDSA") {
    sig = sign(null, Buffer.from(signingInput, "ascii"), opts.privateKey ?? edKey.privateKey);
  } else {
    sig = sign("sha256", Buffer.from(signingInput, "ascii"), opts.privateKey ?? rsaKey.privateKey);
  }
  return `${signingInput}.${b64url(sig)}`;
}

const BASE_NOW_SEC = 1_800_000_000;
const BASE_NOW_MS = BASE_NOW_SEC * 1000;

function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "usr_alice_01",
    org_id: "org_01alpha000000000000000000",
    org_role: "admin",
    actor_kind: "person",
    email: "alice@example.com",
    name: "Alice Operator",
    iat: BASE_NOW_SEC - 30,
    nbf: BASE_NOW_SEC - 30,
    exp: BASE_NOW_SEC + 600,
    ...overrides,
  };
}

describe("Console OIDC verifier (cryptography, claims, and bounded JWKS)", () => {
  it("verifies valid RS256, ES256, and EdDSA person tokens with owner/admin roles", async () => {
    const verifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: { keys: [rsaJwk, ecJwk, edJwk] },
      nowMs: () => BASE_NOW_MS,
    });

    const rsaRes = await verifier.verifyBearerToken(signJwt(baseClaims({ org_role: "owner" })));
    expect(rsaRes).toMatchObject({
      ok: true,
      sub: "usr_alice_01",
      userId: "console:usr_alice_01",
      email: "alice@example.com",
      name: "Alice Operator",
      consoleOrgId: "org_01alpha000000000000000000",
      orgRole: "owner",
    });

    const ecRes = await verifier.verifyBearerToken(
      signJwt(baseClaims({ aud: ["https://other.example.com", AUDIENCE], name: undefined }), {
        alg: "ES256",
        kid: "ec-key-1",
        typ: "JWT",
        privateKey: ecKey.privateKey,
      }),
    );
    expect(ecRes).toMatchObject({
      ok: true,
      userId: "console:usr_alice_01",
      name: "alice@example.com",
      orgRole: "admin",
    });

    const edRes = await verifier.verifyBearerToken(
      signJwt(baseClaims({ email: undefined, name: undefined }), {
        alg: "EdDSA",
        kid: "ed-key-1",
        typ: null,
        privateKey: edKey.privateKey,
      }),
    );
    expect(edRes).toMatchObject({
      ok: true,
      userId: "console:usr_alice_01",
      email: "",
      name: "console:usr_alice_01",
      orgRole: "admin",
    });
  });

  it("rejects actor_kind=agent, missing actor_kind, and non-governance roles with 403", async () => {
    const verifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: { keys: [rsaJwk] },
      nowMs: () => BASE_NOW_MS,
    });

    const agentRes = await verifier.verifyBearerToken(signJwt(baseClaims({ actor_kind: "agent" })));
    expect(agentRes).toMatchObject({ ok: false, status: 403, code: "agent_not_allowed" });

    const missingActorClaims = baseClaims();
    delete missingActorClaims["actor_kind"];
    const missingActorRes = await verifier.verifyBearerToken(signJwt(missingActorClaims));
    expect(missingActorRes).toMatchObject({ ok: false, status: 403, code: "agent_not_allowed" });

    const viewerRes = await verifier.verifyBearerToken(signJwt(baseClaims({ org_role: "viewer" })));
    expect(viewerRes).toMatchObject({ ok: false, status: 403, code: "insufficient_role" });

    const memberRes = await verifier.verifyBearerToken(signJwt(baseClaims({ org_role: "member" })));
    expect(memberRes).toMatchObject({ ok: false, status: 403, code: "insufficient_role" });

    // Unverified signature with actor_kind=agent MUST return 401 (never leak 403 before sig check).
    const forgedAgent = signJwt(baseClaims({ actor_kind: "agent" }), {
      privateKey: rsaKey2.privateKey,
    });
    const forgedRes = await verifier.verifyBearerToken(forgedAgent);
    expect(forgedRes).toMatchObject({ ok: false, status: 401, code: "invalid_token" });
  });

  it("rejects alg=none, HS256, wrong iss/aud, expired/future nbf, weak keys, private JWKs, and header injection with 401", async () => {
    const verifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: { keys: [rsaJwk, weakRsaJwk] },
      nowMs: () => BASE_NOW_MS,
    });

    const rsaPem = rsaKey.publicKey.export({ format: "pem", type: "spki" });
    const badTokens: Array<[string, string]> = [
      ["alg=none", signJwt(baseClaims(), { alg: "none" })],
      ["alg=HS256", signJwt(baseClaims(), { alg: "HS256", hmacSecret: rsaPem })],
      ["wrong iss", signJwt(baseClaims({ iss: "https://evil.example.com" }))],
      ["wrong aud", signJwt(baseClaims({ aud: "https://other.example.com" }))],
      ["expired", signJwt(baseClaims({ exp: BASE_NOW_SEC - 60 }))],
      ["future nbf", signJwt(baseClaims({ nbf: BASE_NOW_SEC + 60 }))],
      ["missing sub", signJwt(baseClaims({ sub: "" }))],
      ["missing org_id", signJwt(baseClaims({ org_id: "" }))],
      ["wrong typ", signJwt(baseClaims(), { typ: "dpop+jwt" })],
      [
        "header jku",
        signJwt(baseClaims(), { extraHeader: { jku: "https://evil.example.com/jwks.json" } }),
      ],
      ["header crit", signJwt(baseClaims(), { extraHeader: { crit: ["exp"] } })],
      [
        "weak 1024-bit rsa",
        signJwt(baseClaims(), { kid: "rsa-weak-1", privateKey: weakRsaKey.privateKey }),
      ],
      ["wrong signing key", signJwt(baseClaims(), { privateKey: rsaKey2.privateKey })],
    ];

    for (const [label, tok] of badTokens) {
      const res = await verifier.verifyBearerToken(tok);
      expect(res, label).toMatchObject({ ok: false, status: 401, code: "invalid_token" });
    }

    const privateKeyInJwks = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: { keys: [{ ...rsaJwk, d: "leaked-private-exponent" }] },
      nowMs: () => BASE_NOW_MS,
    });
    expect(await privateKeyInJwks.verifyBearerToken(signJwt(baseClaims()))).toMatchObject({
      ok: false,
      status: 401,
      code: "invalid_token",
    });

    const duplicateKid = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: { keys: [rsaJwk, rsaJwk] },
      nowMs: () => BASE_NOW_MS,
    });
    expect(await duplicateKid.verifyBearerToken(signJwt(baseClaims()))).toMatchObject({
      ok: false,
      status: 401,
      code: "invalid_token",
    });
  });

  it("enforces bounded remote JWKS fetch (redirect=error, 256 KiB cap, timeout) and 30s single-flight cooldown on unknown kid", async () => {
    let clockMs = BASE_NOW_MS;
    let fetchCount = 0;
    let servedKeys: JsonWebKey[] = [rsaJwk];
    let lastRedirectMode: string | undefined;

    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      fetchCount++;
      lastRedirectMode = init?.redirect;
      return new Response(JSON.stringify({ keys: servedKeys }), {
        status: 200,
        headers: { "content-type": "application/jwk-set+json" },
      });
    });

    const verifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      fetch: mockFetch,
      nowMs: () => clockMs,
    });
    expect(verifier.jwksUrl).toBe(`${ISSUER}/.well-known/jwks.json`);

    // 1. Cold start fetches once and caches steady-state known kid.
    expect((await verifier.verifyBearerToken(signJwt(baseClaims()))).ok).toBe(true);
    expect(lastRedirectMode).toBe("error");
    expect((await verifier.verifyBearerToken(signJwt(baseClaims()))).ok).toBe(true);
    expect(fetchCount).toBe(1);

    // 2. Advance past initial cooldown and fire 5 concurrent unknown-kid requests -> single-flight (1 fetch).
    clockMs += 31_000;
    const unknownTok = signJwt(baseClaims(), { kid: "rsa-key-2", privateKey: rsaKey2.privateKey });
    const burst = await Promise.all(
      Array.from({ length: 5 }, () => verifier.verifyBearerToken(unknownTok)),
    );
    expect(burst.every((r) => !r.ok && r.status === 401)).toBe(true);
    expect(fetchCount).toBe(2);

    // 3. Another unknown-kid request inside 30s cooldown triggers 0 fetches.
    clockMs += 10_000;
    expect(await verifier.verifyBearerToken(unknownTok)).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(fetchCount).toBe(2);

    // 4. Advance past 30s cooldown after key rotation -> refreshes once and verifies kid=rsa-key-2.
    servedKeys = [rsaJwk, rsaJwk2];
    clockMs += 21_000;
    expect((await verifier.verifyBearerToken(unknownTok)).ok).toBe(true);
    expect(fetchCount).toBe(3);

    // 5. Oversized (>256 KiB), redirected, and timed-out JWKS responses fail closed with 503.
    const hugeBody = "x".repeat(256 * 1024 + 10);
    const oversizedVerifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      fetch: vi.fn(
        async () =>
          new Response(hugeBody, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
      nowMs: () => BASE_NOW_MS,
    });
    expect(await oversizedVerifier.verifyBearerToken(signJwt(baseClaims()))).toMatchObject({
      ok: false,
      status: 503,
      code: "oidc_jwks_unavailable",
    });

    const timeoutVerifier = createConsoleOidcVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksTimeoutMs: 25,
      fetch: vi.fn(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
      nowMs: () => BASE_NOW_MS,
    });
    expect(await timeoutVerifier.verifyBearerToken(signJwt(baseClaims()))).toMatchObject({
      ok: false,
      status: 503,
      code: "oidc_jwks_unavailable",
    });
  });

  it("enforces fail-closed env parsing, HTTPS-only in production, and strict org map JSON", () => {
    expect(readConsoleOidcConfigFromEnv({})).toBeUndefined();

    expect(() =>
      readConsoleOidcConfigFromEnv({
        ACTION_LEDGER_CONSOLE_OIDC_ISSUER: ISSUER,
      }),
    ).toThrow(/Partial Console OIDC config/);

    expect(() =>
      readConsoleOidcConfigFromEnv({
        NODE_ENV: "production",
        ACTION_LEDGER_CONSOLE_OIDC_ISSUER: "http://127.0.0.1:3000",
        ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE: "http://127.0.0.1:4100",
      }),
    ).toThrow(/canonical HTTPS URL/);

    expect(() =>
      readConsoleOidcConfigFromEnv({
        NODE_ENV: "development",
        ACTION_LEDGER_CONSOLE_OIDC_ISSUER: "http://console.example.com",
        ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE: AUDIENCE,
      }),
    ).toThrow(/canonical HTTPS URL/);

    const devLoopback = readConsoleOidcConfigFromEnv({
      NODE_ENV: "development",
      ACTION_LEDGER_CONSOLE_OIDC_ISSUER: "http://127.0.0.1:3000",
      ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE: "http://127.0.0.1:4100",
      ACTION_LEDGER_CONSOLE_OIDC_JWKS_URL: "http://127.0.0.1:3000/api/auth/jwks",
      ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON: JSON.stringify({
        console_org_a: "org_01alpha000000000000000000",
      }),
    });
    expect(devLoopback).toBeDefined();
    expect(devLoopback!.allowLoopbackHttp).toBe(true);
    expect(devLoopback!.jwksUrl).toBe("http://127.0.0.1:3000/api/auth/jwks");
    expect((devLoopback!.orgMap as ReadonlyMap<string, string>).get("console_org_a")).toBe(
      "org_01alpha000000000000000000",
    );

    expect(() => parseConsoleOidcOrgMapJson("[]")).toThrow(/JSON object/);
    expect(() => parseConsoleOidcOrgMapJson('{"__proto__":"org_1"}')).toThrow(/JSON object/);
    expect(() => parseConsoleOidcOrgMapJson('{"console_org_a":""}')).toThrow(/valid org ID/);

    expect(extractBearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(extractBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(extractBearerToken("Bearer tok1 tok2")).toBeNull();

    expect(
      hasBetterAuthSessionCookie(new Headers({ cookie: "better-auth.session_token=abc" })),
    ).toBe(true);
    expect(
      hasBetterAuthSessionCookie(
        new Headers({ cookie: "theme=dark; __Secure-better-auth.session_token=xyz" }),
      ),
    ).toBe(true);
    expect(hasBetterAuthSessionCookie(new Headers({ cookie: "theme=dark" }))).toBe(false);
  });
});

describe("Console OIDC HTTP bridge (createApp + requireHuman + org scoping + CSRF)", () => {
  const ORG_A = { id: "org_01alpha000000000000000000", slug: "acme-alpha" };
  const ORG_B = { id: "org_01beta0000000000000000000", slug: "beta-brand" };
  const ORGS = new Map([
    [ORG_A.id, ORG_A],
    [ORG_B.id, ORG_B],
  ]);

  function assertMember(
    human: HumanPrincipal,
    orgId: string,
    allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[],
  ) {
    if (human.authSource === "console_oidc") {
      const check = checkConsoleOidcOrgScope({
        orgId,
        consoleOrgId: human.consoleOrgId,
        mappedOrgId: human.mappedOrgId,
        orgRole: human.orgRole,
        orgRow: ORGS.get(orgId) ?? null,
        allowedRoles,
      });
      if (!check.ok) {
        throw new ServiceError(check.status, {
          code: check.code,
          message: check.message,
          retryable: false,
          next_action: check.nextAction,
        });
      }
      return check.role;
    }
    if (orgId !== ORG_A.id) {
      throw new ServiceError(404, {
        code: "not_found",
        message: "Organization or resource not found.",
        retryable: false,
        next_action: "Verify the organization ID and membership.",
      });
    }
    return "owner" as const;
  }

  function makeTestHarness(opts: {
    consoleOidc?: ConsoleOidcConfig;
    cookieUser?: HumanPrincipal | null;
  }) {
    const resolver = createHumanAuthResolver({
      resolveSession: async (headers: Headers) => {
        if (
          opts.cookieUser &&
          headers.get("cookie")?.includes("better-auth.session_token=valid-session")
        ) {
          return opts.cookieUser;
        }
        return null;
      },
      ...(opts.consoleOidc ? { consoleOidc: opts.consoleOidc } : {}),
    });

    const authWrapper: ActionLedgerAuth = {
      handler: async () => new Response("ok"),
      resolveHuman: resolver.resolveHuman,
      resolveHumanAuth: resolver.resolveHumanAuth,
      resolveAgent: async () => null,
      signUpEmail: async () => ({ user: { id: "unused" } }),
    };

    const decidedBy: Array<{ userId: string; orgId: string; actionId: string }> = [];
    const service = {
      listActionsForHuman: vi.fn(async (human: HumanPrincipal, orgId: string) => {
        assertMember(human, orgId, ["owner", "admin", "approver", "viewer"]);
        return [{ id: "act_01", orgId, status: "pending_approval" }];
      }),
      decideAction: vi.fn(async (human: HumanPrincipal, orgId: string, actionId: string) => {
        assertMember(human, orgId, ["owner", "admin", "approver"]);
        decidedBy.push({ userId: human.userId, orgId, actionId });
        return {
          action: { id: actionId, orgId, status: "approved" },
          receipt: { id: "rcpt_01", actorType: "human", actorId: human.userId },
        };
      }),
      assertHumanMember: vi.fn(
        async (
          human: HumanPrincipal,
          orgId: string,
          allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[] = [
            "owner",
            "admin",
            "approver",
            "viewer",
          ],
        ) => assertMember(human, orgId, allowedRoles),
      ),
      listOrgsForHuman: vi.fn(async (human: HumanPrincipal) => {
        if (human.authSource === "console_oidc") {
          const targetId = human.mappedOrgId ?? human.consoleOrgId;
          const row = targetId ? ORGS.get(targetId) : undefined;
          return row ? [{ ...row, role: human.orgRole ?? "admin" }] : [];
        }
        return [{ ...ORG_A, role: "owner" }];
      }),
    } as unknown as ActionLedgerService;

    const app = createApp({
      auth: authWrapper,
      service,
      origin: AUDIENCE,
      cockpitOrigin: COCKPIT_ORIGIN,
    });

    return { app, service, decidedBy };
  }

  it("allows valid RS256 Console OIDC person JWT on GET actions and POST decide without Origin header", async () => {
    const { app, decidedBy } = makeTestHarness({
      consoleOidc: {
        issuer: ISSUER,
        audience: AUDIENCE,
        jwks: { keys: [rsaJwk] },
        nowMs: () => BASE_NOW_MS,
      },
    });
    const jwt = signJwt(baseClaims({ org_id: ORG_A.id }));

    const listRes = await app.request(`/v1/orgs/${ORG_A.id}/actions`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { actions: unknown[] }).actions).toHaveLength(1);

    // Server-to-server BFF POST without Origin header succeeds for verified Bearer OIDC JWT.
    const decideRes = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(decideRes.status).toBe(200);
    expect(decidedBy).toEqual([
      { userId: "console:usr_alice_01", orgId: ORG_A.id, actionId: "act_01" },
    ]);
  });

  it("enforces strict org scoping (403 on wrong org_id, both direct and via orgMap)", async () => {
    const direct = makeTestHarness({
      consoleOidc: {
        issuer: ISSUER,
        audience: AUDIENCE,
        jwks: { keys: [rsaJwk] },
        nowMs: () => BASE_NOW_MS,
      },
    });
    const orgAToken = signJwt(baseClaims({ org_id: ORG_A.id }));

    // Org A token cannot read or decide Org B.
    const crossList = await direct.app.request(`/v1/orgs/${ORG_B.id}/actions`, {
      headers: { authorization: `Bearer ${orgAToken}` },
    });
    expect(crossList.status).toBe(403);
    expect(((await crossList.json()) as { code: string }).code).toBe("org_mismatch");

    const crossDecide = await direct.app.request(`/v1/orgs/${ORG_B.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${orgAToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(crossDecide.status).toBe(403);
    expect(((await crossDecide.json()) as { code: string }).code).toBe("org_mismatch");

    // Org slug direct match also succeeds when orgMap is omitted.
    const slugToken = signJwt(baseClaims({ org_id: ORG_A.slug }));
    expect(
      (
        await direct.app.request(`/v1/orgs/${ORG_A.id}/actions`, {
          headers: { authorization: `Bearer ${slugToken}` },
        })
      ).status,
    ).toBe(200);

    // Explicit orgMap strictly enforces mapped org and fails closed on unmapped orgs.
    const mapped = makeTestHarness({
      consoleOidc: {
        issuer: ISSUER,
        audience: AUDIENCE,
        jwks: { keys: [rsaJwk] },
        orgMap: { console_org_acme: ORG_A.id },
        nowMs: () => BASE_NOW_MS,
      },
    });
    const mappedOkTok = signJwt(baseClaims({ org_id: "console_org_acme" }));
    expect(
      (
        await mapped.app.request(`/v1/orgs/${ORG_A.id}/actions`, {
          headers: { authorization: `Bearer ${mappedOkTok}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await mapped.app.request(`/v1/orgs/${ORG_B.id}/actions`, {
          headers: { authorization: `Bearer ${mappedOkTok}` },
        })
      ).status,
    ).toBe(403);

    const unmappedTok = signJwt(baseClaims({ org_id: ORG_A.id }));
    const unmappedRes = await mapped.app.request(`/v1/orgs/${ORG_A.id}/actions`, {
      headers: { authorization: `Bearer ${unmappedTok}` },
    });
    expect(unmappedRes.status).toBe(403);
    expect(((await unmappedRes.json()) as { code: string }).code).toBe("org_not_mapped");
  });

  it("blocks actor_kind=agent, missing actor_kind, and Bearer al_* API keys with 403 agent_not_allowed", async () => {
    const { app } = makeTestHarness({
      consoleOidc: {
        issuer: ISSUER,
        audience: AUDIENCE,
        jwks: { keys: [rsaJwk] },
        nowMs: () => BASE_NOW_MS,
      },
    });

    const apiKeyRes = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: "Bearer al_live_1234567890abcdef1234",
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(apiKeyRes.status).toBe(403);
    expect(((await apiKeyRes.json()) as { code: string }).code).toBe("agent_not_allowed");

    const agentJwt = signJwt(baseClaims({ org_id: ORG_A.id, actor_kind: "agent" }));
    const agentJwtRes = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${agentJwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(agentJwtRes.status).toBe(403);
    expect(((await agentJwtRes.json()) as { code: string }).code).toBe("agent_not_allowed");

    const missingClaims = baseClaims({ org_id: ORG_A.id });
    delete missingClaims["actor_kind"];
    const missingActorRes = await app.request(`/v1/orgs/${ORG_A.id}/actions`, {
      headers: { authorization: `Bearer ${signJwt(missingClaims)}` },
    });
    expect(missingActorRes.status).toBe(403);
    expect(((await missingActorRes.json()) as { code: string }).code).toBe("agent_not_allowed");
  });

  it("rejects dual credentials (Cookie + Authorization: Bearer) with 401 fail-closed", async () => {
    const { app } = makeTestHarness({
      consoleOidc: {
        issuer: ISSUER,
        audience: AUDIENCE,
        jwks: { keys: [rsaJwk] },
        nowMs: () => BASE_NOW_MS,
      },
      cookieUser: {
        kind: "human",
        authSource: "session",
        userId: "usr_session_1",
        email: "owner@example.com",
        name: "Session Owner",
      },
    });
    const jwt = signJwt(baseClaims({ org_id: ORG_A.id }));

    const dualGet = await app.request(`/v1/orgs/${ORG_A.id}/actions`, {
      headers: {
        authorization: `Bearer ${jwt}`,
        cookie: "better-auth.session_token=valid-session",
      },
    });
    expect(dualGet.status).toBe(401);
    expect(((await dualGet.json()) as { code: string }).code).toBe("dual_credentials_not_allowed");

    const dualPost = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        cookie: "__Secure-better-auth.session_token=valid-session",
        origin: COCKPIT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(dualPost.status).toBe(401);
    expect(((await dualPost.json()) as { code: string }).code).toBe("dual_credentials_not_allowed");
  });

  it("fails closed with 401 human_session_required when OIDC is unconfigured and preserves cookie CSRF checks", async () => {
    const { app } = makeTestHarness({
      cookieUser: {
        kind: "human",
        authSource: "session",
        userId: "usr_session_1",
        email: "owner@example.com",
        name: "Session Owner",
      },
    });
    const jwt = signJwt(baseClaims({ org_id: ORG_A.id }));

    const unconfiguredGet = await app.request(`/v1/orgs/${ORG_A.id}/actions`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(unconfiguredGet.status).toBe(401);
    expect(((await unconfiguredGet.json()) as { code: string }).code).toBe(
      "human_session_required",
    );

    const unconfiguredPost = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(unconfiguredPost.status).toBe(401);
    expect(((await unconfiguredPost.json()) as { code: string }).code).toBe(
      "human_session_required",
    );

    // Cookie-authenticated mutation without Origin is still blocked by CSRF check.
    const noOriginCookie = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        cookie: "better-auth.session_token=valid-session",
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(noOriginCookie.status).toBe(403);
    expect(((await noOriginCookie.json()) as { code: string }).code).toBe("csrf_origin_refused");

    // Cookie-authenticated mutation with cross-site Sec-Fetch-Site is still blocked.
    const crossSiteCookie = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        cookie: "better-auth.session_token=valid-session",
        origin: COCKPIT_ORIGIN,
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(crossSiteCookie.status).toBe(403);
    expect(((await crossSiteCookie.json()) as { code: string }).code).toBe("csrf_origin_refused");

    // Cookie-authenticated mutation with trusted Origin succeeds unchanged.
    const okCookie = await app.request(`/v1/orgs/${ORG_A.id}/actions/act_01/decide`, {
      method: "POST",
      headers: {
        cookie: "better-auth.session_token=valid-session",
        origin: COCKPIT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ verdict: "approve", payloadSha256: "a".repeat(64) }),
    });
    expect(okCookie.status).toBe(200);
  });
});
