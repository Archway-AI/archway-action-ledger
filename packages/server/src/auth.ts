import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import type pg from "pg";
import {
  createConsoleOidcVerifier,
  extractBearerToken,
  hasBetterAuthSessionCookie,
  type ConsoleOidcConfig,
  type ConsoleOidcGovernanceRole,
} from "./console-oidc.ts";

export interface AuthConfig {
  readonly pool: pg.Pool;
  readonly origin: string;
  readonly secret: string;
  readonly trustedOrigins?: readonly string[];
  readonly google?: { readonly clientId: string; readonly clientSecret: string };
  readonly consoleOidc?: ConsoleOidcConfig;
}

export interface HumanPrincipal {
  readonly kind: "human";
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly authSource?: "session" | "console_oidc";
  readonly consoleOrgId?: string;
  readonly mappedOrgId?: string;
  readonly orgRole?: ConsoleOidcGovernanceRole;
}

export type ResolveHumanResult =
  | {
      readonly ok: true;
      readonly human: HumanPrincipal;
      readonly authMethod: "session" | "console_oidc";
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly code: string;
      readonly message: string;
      readonly retryable: boolean;
      readonly nextAction: string;
    };

export interface AgentPrincipal {
  readonly kind: "agent";
  readonly keyId: string;
  readonly orgId: string;
  readonly agentId: string;
  readonly name: string;
  readonly scopes: readonly string[];
}

export type Caller = HumanPrincipal | AgentPrincipal;

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateApiKeyToken(env: "live" | "dev" = "live"): {
  rawKey: string;
  prefix: string;
  hash: string;
} {
  const token = randomBytes(24).toString("base64url");
  const rawKey = `al_${env}_${token}`;
  return {
    rawKey,
    prefix: rawKey.slice(0, 14),
    hash: sha256Hex(rawKey),
  };
}

function normalizeOrigin(raw: string): string {
  return new URL(raw).origin;
}

export function createHumanAuthResolver(opts: {
  readonly resolveSession: (headers: Headers) => Promise<HumanPrincipal | null>;
  readonly consoleOidc?: ConsoleOidcConfig;
}) {
  const consoleOidcVerifier = opts.consoleOidc ? createConsoleOidcVerifier(opts.consoleOidc) : null;

  async function resolveHumanAuth(headers: Headers): Promise<ResolveHumanResult> {
    const authHeader = headers.get("authorization")?.trim() ?? "";
    if (authHeader.length > 0) {
      if (/^Bearer\s+al_/i.test(authHeader)) {
        return {
          ok: false,
          status: 403,
          code: "agent_not_allowed",
          message:
            "Agents and machine API keys cannot perform human approval or governance control actions.",
          retryable: false,
          nextAction: "Have an authenticated human complete this step in Cockpit or Slack.",
        };
      }

      if (hasBetterAuthSessionCookie(headers)) {
        return {
          ok: false,
          status: 401,
          code: "dual_credentials_not_allowed",
          message: "Cannot supply both a session cookie and an Authorization header.",
          retryable: false,
          nextAction: "Send either a Better Auth session cookie or a Bearer token, not both.",
        };
      }
      if (headers.get("cookie")?.trim()) {
        const cookieSession = await opts.resolveSession(headers);
        if (cookieSession) {
          return {
            ok: false,
            status: 401,
            code: "dual_credentials_not_allowed",
            message: "Cannot supply both a session cookie and an Authorization header.",
            retryable: false,
            nextAction: "Send either a Better Auth session cookie or a Bearer token, not both.",
          };
        }
      }

      if (!consoleOidcVerifier) {
        return {
          ok: false,
          status: 401,
          code: "human_session_required",
          message: "Authenticated human session required.",
          retryable: false,
          nextAction: "Sign in via /api/auth/sign-in/email or Cockpit.",
        };
      }

      const token = extractBearerToken(authHeader);
      if (!token) {
        return {
          ok: false,
          status: 401,
          code: "invalid_token",
          message: "Malformed Authorization Bearer header.",
          retryable: false,
          nextAction: "Supply a valid Console OIDC Bearer JWT.",
        };
      }

      const verified = await consoleOidcVerifier.verifyBearerToken(token);
      if (!verified.ok) {
        return verified;
      }

      return {
        ok: true,
        authMethod: "console_oidc",
        human: {
          kind: "human",
          authSource: "console_oidc",
          userId: verified.userId,
          email: verified.email,
          name: verified.name,
          consoleOrgId: verified.consoleOrgId,
          ...(verified.mappedOrgId !== undefined ? { mappedOrgId: verified.mappedOrgId } : {}),
          orgRole: verified.orgRole,
        },
      };
    }

    const sessionHuman = await opts.resolveSession(headers);
    if (!sessionHuman) {
      return {
        ok: false,
        status: 401,
        code: "human_session_required",
        message: "Authenticated human session required.",
        retryable: false,
        nextAction: "Sign in via /api/auth/sign-in/email or Cockpit.",
      };
    }

    return { ok: true, authMethod: "session", human: sessionHuman };
  }

  async function resolveHuman(headers: Headers): Promise<HumanPrincipal | null> {
    const res = await resolveHumanAuth(headers);
    return res.ok ? res.human : null;
  }

  return { resolveHuman, resolveHumanAuth };
}

export function createActionLedgerAuth(cfg: AuthConfig) {
  if (Buffer.byteLength(cfg.secret, "utf8") < 32) {
    throw new RangeError("ACTION_LEDGER_AUTH_SECRET must be at least 32 UTF-8 bytes");
  }
  const baseOrigin = normalizeOrigin(cfg.origin);
  const origins = Array.from(
    new Set([baseOrigin, ...(cfg.trustedOrigins ?? []).map((o) => normalizeOrigin(o))]),
  );
  const isHttps = baseOrigin.startsWith("https://");

  const auth = betterAuth({
    appName: "Archway Action Ledger",
    baseURL: baseOrigin,
    basePath: "/api/auth",
    secret: cfg.secret,
    database: cfg.pool,
    trustedOrigins: origins,
    telemetry: { enabled: false },
    logger: { disabled: true },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
    },
    ...(cfg.google
      ? {
          socialProviders: {
            google: {
              clientId: cfg.google.clientId,
              clientSecret: cfg.google.clientSecret,
            },
          },
          account: {
            accountLinking: {
              enabled: true,
              trustedProviders: ["google"],
            },
          },
        }
      : {}),
    session: {
      expiresIn: 60 * 60 * 12,
      updateAge: 60 * 60,
      cookieCache: { enabled: false },
    },
    advanced: {
      useSecureCookies: isHttps,
    },
  });

  async function resolveSessionHuman(headers: Headers): Promise<HumanPrincipal | null> {
    const s = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    if (!s?.user) return null;
    return {
      kind: "human",
      authSource: "session",
      userId: s.user.id,
      email: s.user.email,
      name: s.user.name,
    };
  }

  const { resolveHuman, resolveHumanAuth } = createHumanAuthResolver({
    resolveSession: resolveSessionHuman,
    ...(cfg.consoleOidc ? { consoleOidc: cfg.consoleOidc } : {}),
  });

  async function resolveAgent(headers: Headers): Promise<AgentPrincipal | null> {
    const authHeader = headers.get("authorization");
    if (!authHeader) return null;
    const match = /^Bearer\s+(al_(?:live|dev)_[A-Za-z0-9_-]{16,})$/.exec(authHeader.trim());
    if (!match?.[1]) return null;
    const hash = sha256Hex(match[1]);
    const res = await cfg.pool.query<{
      id: string;
      org_id: string;
      agent_id: string;
      name: string;
      scopes: string[];
    }>(`SELECT id, org_id, agent_id, name, scopes FROM al_lookup_api_key($1)`, [hash]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      kind: "agent",
      keyId: row.id,
      orgId: row.org_id,
      agentId: row.agent_id,
      name: row.name,
      scopes: row.scopes,
    };
  }

  async function signUpEmail(body: {
    email: string;
    password: string;
    name: string;
  }): Promise<{ user: { id: string } }> {
    const created = await auth.api.signUpEmail({ body });
    return { user: { id: created.user.id } };
  }

  return {
    handler: (req: Request): Promise<Response> => auth.handler(req),
    resolveHuman,
    resolveHumanAuth,
    resolveAgent,
    signUpEmail,
  };
}

export type ActionLedgerAuth = ReturnType<typeof createActionLedgerAuth>;
