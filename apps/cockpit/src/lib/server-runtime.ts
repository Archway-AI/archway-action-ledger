import {
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  createSlackNotifier,
  readConsoleOidcConfigFromEnv,
} from "@archwayai/action-ledger-server";

type FetchApp = { fetch: (req: Request) => Response | Promise<Response> };

const RUNTIME_SYMBOL = Symbol.for("archway.actionLedger.embeddedRuntime");

interface RuntimeState {
  appPromise: Promise<FetchApp> | null;
}

function getRuntimeState(): RuntimeState {
  const g = globalThis as Record<symbol, RuntimeState | undefined>;
  let state = g[RUNTIME_SYMBOL];
  if (!state) {
    state = { appPromise: null };
    g[RUNTIME_SYMBOL] = state;
  }
  return state;
}

function toHttpsOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return new URL(withScheme).origin;
}

export function resolveRuntimeOrigins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { origin: string; cockpitOrigin: string; trustedOrigins: string[] } {
  const explicitOrigin = toHttpsOrigin(env["ACTION_LEDGER_ORIGIN"]);
  const vercelEnv = env["VERCEL_ENV"]?.trim().toLowerCase();
  const branchOrigin = toHttpsOrigin(env["VERCEL_BRANCH_URL"]);
  const deployOrigin = toHttpsOrigin(env["VERCEL_URL"]);
  const prodOrigin = toHttpsOrigin(env["VERCEL_PROJECT_PRODUCTION_URL"]);

  let origin: string;
  if (explicitOrigin) {
    origin = explicitOrigin;
  } else if (vercelEnv === "preview") {
    origin = branchOrigin ?? deployOrigin ?? "http://localhost:4101";
  } else {
    origin = prodOrigin ?? deployOrigin ?? "http://localhost:4101";
  }

  const cockpitOrigin = toHttpsOrigin(env["COCKPIT_ORIGIN"]) ?? origin;
  const trustedSet = new Set<string>([origin, cockpitOrigin]);
  if (vercelEnv === "preview") {
    if (branchOrigin) trustedSet.add(branchOrigin);
    if (deployOrigin) trustedSet.add(deployOrigin);
  }
  return { origin, cockpitOrigin, trustedOrigins: Array.from(trustedSet) };
}

function buildApp(
  databaseUrl: string,
  authSecret: string,
  warrantSecret: string,
): Promise<FetchApp> {
  return (async () => {
    const pool = createPool(databaseUrl, 5);
    try {
      const { origin, cockpitOrigin, trustedOrigins } = resolveRuntimeOrigins();
      const googleId = process.env["GOOGLE_CLIENT_ID"]?.trim();
      const googleSecret = process.env["GOOGLE_CLIENT_SECRET"]?.trim();
      const consoleOidc = readConsoleOidcConfigFromEnv(process.env);
      const auth = createActionLedgerAuth({
        pool,
        origin,
        secret: authSecret,
        trustedOrigins,
        ...(googleId && googleSecret
          ? { google: { clientId: googleId, clientSecret: googleSecret } }
          : {}),
        ...(consoleOidc ? { consoleOidc } : {}),
      });

      const slackToken = process.env["SLACK_BOT_TOKEN"]?.trim();
      const slackSigningSecret = process.env["SLACK_SIGNING_SECRET"]?.trim();
      const subjectPepper = process.env["ACTION_LEDGER_SUBJECT_PEPPER"]?.trim();

      const service = createActionLedgerService({
        pool,
        auth,
        warrantSecret,
        ...(subjectPepper ? { subjectPepper } : {}),
        cockpitOrigin,
        ...(slackToken ? { slack: createSlackNotifier(slackToken) } : {}),
      });

      return createApp({
        auth,
        service,
        origin,
        cockpitOrigin,
        trustedOrigins,
        disableSse: process.env["VERCEL"] === "1",
        ...(slackSigningSecret ? { slackSigningSecret } : {}),
      });
    } catch (err) {
      await pool.end().catch(() => {});
      throw err;
    }
  })();
}

function json503(code: string, message: string, retryable: boolean, nextAction: string): Response {
  return new Response(
    JSON.stringify({
      code,
      message,
      retryable,
      next_action: nextAction,
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    },
  );
}

export async function handleActionLedgerRequest(req: Request): Promise<Response> {
  const databaseUrl = process.env["DATABASE_URL"]?.trim();
  const authSecret = process.env["ACTION_LEDGER_AUTH_SECRET"]?.trim();
  const warrantSecret = process.env["ACTION_LEDGER_WARRANT_SECRET"]?.trim();

  if (!databaseUrl || !authSecret || !warrantSecret) {
    return json503(
      "embedded_server_not_configured",
      "Embedded Action Ledger server is not configured (missing DATABASE_URL, ACTION_LEDGER_AUTH_SECRET, or ACTION_LEDGER_WARRANT_SECRET).",
      false,
      "Set DATABASE_URL + secrets on this deployment, or point NEXT_PUBLIC_ACTION_LEDGER_URL to your standalone server.",
    );
  }

  const state = getRuntimeState();
  if (!state.appPromise) {
    state.appPromise = buildApp(databaseUrl, authSecret, warrantSecret).catch((err) => {
      state.appPromise = null;
      throw err;
    });
  }

  let app: FetchApp;
  try {
    app = await state.appPromise;
  } catch (err) {
    console.error(
      "[action-ledger] embedded server initialization failed:",
      err instanceof Error ? err.message : String(err),
    );
    return json503(
      "embedded_server_init_failed",
      "Embedded Action Ledger server failed to initialize.",
      true,
      "Check DATABASE_URL, origin configuration, and 32+ byte secret lengths in server logs.",
    );
  }
  return app.fetch(req);
}
