import {
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  runMigrations,
  createSlackNotifier,
} from "@archwayai/action-ledger-server";

type FetchApp = { fetch: (req: Request) => Response | Promise<Response> };

let appPromise: Promise<FetchApp> | null = null;

function resolveServerOrigin(): string {
  const explicit = process.env["ACTION_LEDGER_ORIGIN"]?.trim();
  if (explicit) return explicit;
  const prodHost = process.env["VERCEL_PROJECT_PRODUCTION_URL"]?.trim();
  if (prodHost) return `https://${prodHost}`;
  const previewHost = process.env["VERCEL_URL"]?.trim();
  if (previewHost) return `https://${previewHost}`;
  return "http://localhost:4101";
}

function buildApp(
  databaseUrl: string,
  authSecret: string,
  warrantSecret: string,
): Promise<FetchApp> {
  return (async () => {
    const pool = createPool(databaseUrl, 5);
    if (process.env["ACTION_LEDGER_SKIP_MIGRATIONS"] !== "1") {
      await runMigrations(pool);
    }

    const origin = resolveServerOrigin();
    const cockpitOrigin = process.env["COCKPIT_ORIGIN"]?.trim() || origin;
    const trusted = Array.from(new Set([origin, cockpitOrigin]));

    const googleId = process.env["GOOGLE_CLIENT_ID"]?.trim();
    const googleSecret = process.env["GOOGLE_CLIENT_SECRET"]?.trim();
    const auth = createActionLedgerAuth({
      pool,
      origin,
      secret: authSecret,
      trustedOrigins: trusted,
      ...(googleId && googleSecret
        ? { google: { clientId: googleId, clientSecret: googleSecret } }
        : {}),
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
      ...(slackSigningSecret ? { slackSigningSecret } : {}),
    });
  })();
}

export async function handleActionLedgerRequest(req: Request): Promise<Response> {
  const databaseUrl = process.env["DATABASE_URL"]?.trim();
  const authSecret = process.env["ACTION_LEDGER_AUTH_SECRET"]?.trim();
  const warrantSecret = process.env["ACTION_LEDGER_WARRANT_SECRET"]?.trim();

  if (!databaseUrl || !authSecret || !warrantSecret) {
    return new Response(
      JSON.stringify({
        code: "embedded_server_not_configured",
        message:
          "Embedded Action Ledger server is not configured (missing DATABASE_URL, ACTION_LEDGER_AUTH_SECRET, or ACTION_LEDGER_WARRANT_SECRET).",
        retryable: false,
        next_action:
          "Set DATABASE_URL + secrets on this deployment, or point NEXT_PUBLIC_ACTION_LEDGER_URL to your standalone server.",
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
  }

  if (!appPromise) {
    appPromise = buildApp(databaseUrl, authSecret, warrantSecret).catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  const app = await appPromise;
  return app.fetch(req);
}
