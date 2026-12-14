/**
 * One-shot idempotent organization bootstrap CLI (`pnpm bootstrap:org`).
 *
 * Run once against a migrated Postgres 17 database (Neon, RDS, or Docker) so you
 * never need to leave plaintext owner bootstrap passwords in runtime server env vars.
 *
 * Required env vars:
 *   DATABASE_URL, ACTION_LEDGER_AUTH_SECRET, ACTION_LEDGER_WARRANT_SECRET,
 *   ACTION_LEDGER_BOOTSTRAP_ORG, ACTION_LEDGER_BOOTSTRAP_EMAIL, ACTION_LEDGER_BOOTSTRAP_PASSWORD
 *
 * Optional env vars:
 *   ACTION_LEDGER_ORIGIN, COCKPIT_ORIGIN, ACTION_LEDGER_BOOTSTRAP_ORG_NAME,
 *   ACTION_LEDGER_BOOTSTRAP_NAME, ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID,
 *   ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID, ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID,
 *   ACTION_LEDGER_SKIP_MIGRATIONS=1, NODE_ENV=production
 */
import {
  createActionLedgerAuth,
  createActionLedgerService,
  createPool,
  runMigrations,
} from "../packages/server/dist/index.mjs";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    console.error(`[bootstrap-org] Missing required env var: ${name}`);
    process.exit(2);
  }
  return val;
}

async function main() {
  const databaseUrl = requireEnv("DATABASE_URL");
  const authSecret = requireEnv("ACTION_LEDGER_AUTH_SECRET");
  const warrantSecret = requireEnv("ACTION_LEDGER_WARRANT_SECRET");
  const slug = requireEnv("ACTION_LEDGER_BOOTSTRAP_ORG");
  const ownerEmail = requireEnv("ACTION_LEDGER_BOOTSTRAP_EMAIL");
  const ownerPassword = requireEnv("ACTION_LEDGER_BOOTSTRAP_PASSWORD");

  const origin = process.env["ACTION_LEDGER_ORIGIN"]?.trim() || "http://localhost:4100";
  const cockpitOrigin = process.env["COCKPIT_ORIGIN"]?.trim() || origin;
  const orgName = process.env["ACTION_LEDGER_BOOTSTRAP_ORG_NAME"]?.trim() || slug;
  const ownerName = process.env["ACTION_LEDGER_BOOTSTRAP_NAME"]?.trim() || "Owner";
  const slackChannelId = process.env["ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID"]?.trim();
  const slackTeamId = process.env["ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID"]?.trim();
  const ownerSlackUserId = process.env["ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID"]?.trim();
  const slackCount = [slackChannelId, slackTeamId, ownerSlackUserId].filter(Boolean).length;
  if (slackCount > 0 && slackCount < 3) {
    console.error(
      "[bootstrap-org] Partial Slack bootstrap config: set ALL three of ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID, ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID, and ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID (or omit all three).",
    );
    process.exit(2);
  }
  const subjectPepper = process.env["ACTION_LEDGER_SUBJECT_PEPPER"]?.trim();

  const pool = createPool(databaseUrl);
  try {
    if (process.env["ACTION_LEDGER_SKIP_MIGRATIONS"] !== "1") {
      await runMigrations(pool);
    }

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM al_orgs WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    if (existing.rows.length > 0) {
      console.log(
        JSON.stringify(
          {
            created: false,
            slug,
            orgId: existing.rows[0]!.id,
            note: "Organization already exists; mint additional keys via Cockpit /controls.",
          },
          null,
          2,
        ),
      );
      return;
    }

    const auth = createActionLedgerAuth({
      pool,
      origin,
      secret: authSecret,
      trustedOrigins: [origin, cockpitOrigin],
    });
    const service = createActionLedgerService({
      pool,
      auth,
      warrantSecret,
      cockpitOrigin,
      ...(subjectPepper ? { subjectPepper } : {}),
    });

    const boot = await service.bootstrapOrg({
      slug,
      name: orgName,
      ownerEmail,
      ownerPassword,
      ownerName,
      ...(slackChannelId ? { slackChannelId } : {}),
      ...(slackTeamId ? { slackTeamId } : {}),
      ...(ownerSlackUserId ? { ownerSlackUserId } : {}),
      apiKeyEnv: process.env["NODE_ENV"] === "production" ? "live" : "dev",
    });

    console.log(
      JSON.stringify(
        {
          created: true,
          slug,
          orgId: boot.orgId,
          userId: boot.userId,
          agentId: boot.agentId,
          slackBound: Boolean(slackChannelId && slackTeamId && ownerSlackUserId),
          apiKey: boot.apiKey,
          warning: "Store apiKey in your secret manager now — it will never be shown again.",
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  console.error("[bootstrap-org] fatal:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
