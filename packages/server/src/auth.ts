import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import type pg from "pg";

export interface AuthConfig {
  readonly pool: pg.Pool;
  readonly origin: string;
  readonly secret: string;
  readonly trustedOrigins?: readonly string[];
  readonly google?: { readonly clientId: string; readonly clientSecret: string };
}

export interface HumanPrincipal {
  readonly kind: "human";
  readonly userId: string;
  readonly email: string;
  readonly name: string;
}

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

  async function resolveHuman(headers: Headers): Promise<HumanPrincipal | null> {
    const s = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    if (!s?.user) return null;
    return {
      kind: "human",
      userId: s.user.id,
      email: s.user.email,
      name: s.user.name,
    };
  }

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
    resolveAgent,
    signUpEmail,
  };
}

export type ActionLedgerAuth = ReturnType<typeof createActionLedgerAuth>;
