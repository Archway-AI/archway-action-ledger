#!/usr/bin/env node
import { createApp } from "./app.ts";
import { createActionLedgerAuth } from "./auth.ts";
import { readConsoleOidcConfigFromEnv } from "./console-oidc.ts";
import { createPool, runMigrations } from "./db/client.ts";
import { serveHttp } from "./serve.ts";
import { createActionLedgerService } from "./service.ts";
import { createSlackNotifier } from "./slack.ts";

async function main() {
  const migrateOnly =
    process.argv.includes("--migrate-only") || process.env["ACTION_LEDGER_MIGRATE_ONLY"] === "1";
  const skipMigrations = process.env["ACTION_LEDGER_SKIP_MIGRATIONS"] === "1";

  const databaseUrl = process.env["DATABASE_URL"];
  if (!databaseUrl) {
    console.error("Missing required env var: DATABASE_URL");
    process.exit(1);
  }
  if (migrateOnly) {
    const migratePool = createPool(databaseUrl);
    try {
      await runMigrations(migratePool);
      console.log("[action-ledger] migrations applied cleanly.");
    } finally {
      await migratePool.end();
    }
    return;
  }

  const authSecret = process.env["ACTION_LEDGER_AUTH_SECRET"];
  const warrantSecret = process.env["ACTION_LEDGER_WARRANT_SECRET"];
  const port = Number(process.env["PORT"] ?? "4100");
  const host = process.env["HOST"] ?? "0.0.0.0";
  const origin = process.env["ACTION_LEDGER_ORIGIN"] ?? `http://localhost:${port}`;
  const cockpitOrigin = process.env["COCKPIT_ORIGIN"] ?? "http://localhost:4101";

  if (!authSecret || !warrantSecret) {
    console.error(
      "Missing required env vars: DATABASE_URL, ACTION_LEDGER_AUTH_SECRET, ACTION_LEDGER_WARRANT_SECRET",
    );
    process.exit(1);
  }

  const pool = createPool(databaseUrl);
  if (!skipMigrations) {
    await runMigrations(pool);
  }

  const googleId = process.env["GOOGLE_CLIENT_ID"];
  const googleSecret = process.env["GOOGLE_CLIENT_SECRET"];
  const consoleOidc = readConsoleOidcConfigFromEnv(process.env);
  const auth = createActionLedgerAuth({
    pool,
    origin,
    secret: authSecret,
    trustedOrigins: [origin, cockpitOrigin],
    ...(googleId && googleSecret
      ? { google: { clientId: googleId, clientSecret: googleSecret } }
      : {}),
    ...(consoleOidc ? { consoleOidc } : {}),
  });

  const slackToken = process.env["SLACK_BOT_TOKEN"];
  const slackSigningSecret = process.env["SLACK_SIGNING_SECRET"];
  const subjectPepper = process.env["ACTION_LEDGER_SUBJECT_PEPPER"];
  const service = createActionLedgerService({
    pool,
    auth,
    warrantSecret,
    ...(subjectPepper ? { subjectPepper } : {}),
    cockpitOrigin,
    ...(slackToken ? { slack: createSlackNotifier(slackToken) } : {}),
  });

  // Optional idempotent first-boot org bootstrap for zero-friction local/staging setup
  const bootstrapSlug = process.env["ACTION_LEDGER_BOOTSTRAP_ORG"]?.trim();
  const bootstrapEmail = process.env["ACTION_LEDGER_BOOTSTRAP_EMAIL"]?.trim();
  const bootstrapPassword = process.env["ACTION_LEDGER_BOOTSTRAP_PASSWORD"];
  if (bootstrapSlug && bootstrapEmail && bootstrapPassword) {
    const exists = await pool.query<{ id: string }>(
      `SELECT id FROM al_orgs WHERE slug = $1 LIMIT 1`,
      [bootstrapSlug],
    );
    if (exists.rows.length === 0) {
      const slackChannelId = process.env["ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID"]?.trim();
      const slackTeamId = process.env["ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID"]?.trim();
      const ownerSlackUserId = process.env["ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID"]?.trim();
      const slackCount = [slackChannelId, slackTeamId, ownerSlackUserId].filter(Boolean).length;
      if (slackCount > 0 && slackCount < 3) {
        console.error(
          "[action-ledger] Partial Slack bootstrap config: set ALL three of ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID, ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID, and ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID (or omit all three).",
        );
        process.exit(1);
      }
      const boot = await service.bootstrapOrg({
        slug: bootstrapSlug,
        name: process.env["ACTION_LEDGER_BOOTSTRAP_ORG_NAME"]?.trim() || bootstrapSlug,
        ownerEmail: bootstrapEmail,
        ownerPassword: bootstrapPassword,
        ownerName: process.env["ACTION_LEDGER_BOOTSTRAP_NAME"]?.trim() || "Admin",
        ...(slackChannelId ? { slackChannelId } : {}),
        ...(slackTeamId ? { slackTeamId } : {}),
        ...(ownerSlackUserId ? { ownerSlackUserId } : {}),
        apiKeyEnv: process.env["NODE_ENV"] === "production" ? "live" : "dev",
      });
      console.log(
        `[action-ledger] bootstrapped org '${bootstrapSlug}' (${boot.orgId}) for ${bootstrapEmail} (agentId: ${boot.agentId})`,
      );
      if (process.env["ACTION_LEDGER_BOOTSTRAP_PRINT_KEY"] === "1") {
        console.log(`[action-ledger] bootstrap ACTION_LEDGER_API_KEY=${boot.apiKey}`);
      }
    }
  }

  const app = createApp({
    auth,
    service,
    origin,
    cockpitOrigin,
    ...(slackSigningSecret ? { slackSigningSecret } : {}),
  });

  const handle = await serveHttp(app, { host, port });
  console.log(`[action-ledger] listening on ${handle.url} (cockpit origin: ${cockpitOrigin})`);

  const shutdown = async () => {
    await handle.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main().catch((err) => {
  console.error("[action-ledger] fatal:", err);
  process.exit(1);
});
