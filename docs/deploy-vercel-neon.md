# Deploying Archway Action Ledger on Vercel and Neon

This guide deploys the Action Ledger HTTP API (`/v1/*`, `/api/auth/*`, `/health`) and the Cockpit UI (`/requests`, `/activity`, `/ledger`, `/brief`, `/controls`) on one Vercel project backed by Neon Postgres 17 or 18 with a least-privilege `NOSUPERUSER NOBYPASSRLS` application role.

Single-origin hosting removes cross-site CORS preflights and third-party cookie restrictions so `SameSite=Lax` and `Sec-Fetch-Site: same-origin` work without extra configuration.

## 1. Provision Neon Postgres and least-privilege runtime role

Create a Neon Postgres 17 or 18 database. Neon provides two connection strings.

- Use the direct unpooled owner URL (`DATABASE_URL_UNPOOLED` or non-`-pooler` host) as `MIGRATION_DATABASE_URL` for running SQL migrations and `scripts/setup-app-role.sql`.
- Use the pooled `-pooler` host for the Vercel serverless runtime `APP_DATABASE_URL`. Action Ledger avoids PgBouncer-incompatible startup parameters and sets `statement_timeout` transaction-locally inside `withOrgTx`.

Apply migrations (`0001_init.sql`, `0002_hooks_and_feedback.sql`, `0003_perf_indexes.sql`) using the owner (`BYPASSRLS`) role, then create the least-privilege `al_app` runtime role. Pass `APP_DB_PASSWORD` through the environment so it never appears in process arguments.

```bash
# 0. Build workspace packages once locally
pnpm install --frozen-lockfile && pnpm build

# 1. Apply migrations via direct owner URL (creates tables, FORCE RLS, triggers, indexes, and SECURITY DEFINER lookups)
DATABASE_URL="$MIGRATION_DATABASE_URL" ACTION_LEDGER_MIGRATE_ONLY=1 \
  pnpm --filter @archwayai/action-ledger-server exec node dist/bin.mjs --migrate-only

# 2. Create NOSUPERUSER NOBYPASSRLS runtime role (idempotent under Neon neondb_owner)
# On macOS Homebrew libpq with ?sslmode=verify-full, export PGSSLROOTCERT=system so psql uses the OS CA bundle.
export APP_DB_PASSWORD="$(openssl rand -hex 24)"
PGSSLROOTCERT=system psql "$MIGRATION_DATABASE_URL" -v app_role=al_app -f scripts/setup-app-role.sql
```

Build your runtime `APP_DATABASE_URL` by replacing the user and password in your pooled `-pooler` Neon URL with `al_app:${APP_DB_PASSWORD}` and keeping `?sslmode=verify-full`.

```bash
export APP_DATABASE_URL="postgres://al_app:${APP_DB_PASSWORD}@ep-example-pooler.us-east-2.aws.neon.tech/neondb?sslmode=verify-full"
```

## 2. Generate secrets and bootstrap your first organization

Generate three 32-byte secrets and store them in Vercel environment variables or Doppler. Never commit them.

```bash
export ACTION_LEDGER_AUTH_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_WARRANT_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_SUBJECT_PEPPER="$(openssl rand -hex 32)"
```

Run the one-shot bootstrap CLI once against the migrated database so no owner password sits in Vercel runtime variables. Operator-bootstrapped owner rows set `emailVerified = true` so Better Auth Google OAuth account linking works while keeping `requireLocalEmailVerified: true`. When binding Slack during bootstrap, provide all three `ACTION_LEDGER_BOOTSTRAP_SLACK_*` variables or omit all three.

```bash
DATABASE_URL="$APP_DATABASE_URL" \
ACTION_LEDGER_SKIP_MIGRATIONS=1 \
ACTION_LEDGER_ORIGIN="https://ledger.example.com" \
COCKPIT_ORIGIN="https://ledger.example.com" \
ACTION_LEDGER_BOOTSTRAP_ORG="acme" \
ACTION_LEDGER_BOOTSTRAP_ORG_NAME="Acme Ops" \
ACTION_LEDGER_BOOTSTRAP_EMAIL="owner@example.com" \
ACTION_LEDGER_BOOTSTRAP_PASSWORD="replace-with-strong-password" \
ACTION_LEDGER_BOOTSTRAP_NAME="Ops Owner" \
ACTION_LEDGER_BOOTSTRAP_SLACK_CHANNEL_ID="C0123456789" \
ACTION_LEDGER_BOOTSTRAP_SLACK_TEAM_ID="T0123456789" \
ACTION_LEDGER_BOOTSTRAP_OWNER_SLACK_USER_ID="U0123456789" \
NODE_ENV=production \
pnpm bootstrap:org
```

Save the printed `apiKey` (`al_live_...`) in your secret manager right away because it is shown once.

## 3. Deploy to Vercel

Create a Vercel project pointing at this repository with these settings.

- Root Directory: `apps/cockpit`
- Framework Preset: `Next.js`
- Node.js Version: `24.x`
- Install Command: `pnpm install --frozen-lockfile`
- Build Command: `cd ../.. && pnpm --filter @archwayai/action-ledger-cockpit... build`

Set these Production environment variables on Vercel.

| Variable                        | Value                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `DATABASE_URL`                  | Least-privilege `al_app` pooled Neon URL (`?sslmode=verify-full`)                    |
| `ACTION_LEDGER_SKIP_MIGRATIONS` | `1`                                                                                  |
| `ACTION_LEDGER_AUTH_SECRET`     | 64-hex random secret from Step 2                                                     |
| `ACTION_LEDGER_WARRANT_SECRET`  | 64-hex random secret from Step 2                                                     |
| `ACTION_LEDGER_SUBJECT_PEPPER`  | 64-hex random secret from Step 2                                                     |
| `ACTION_LEDGER_ORIGIN`          | `https://ledger.example.com` (omit on Preview so Vercel Preview URLs auto-resolve)   |
| `COCKPIT_ORIGIN`                | Same as `ACTION_LEDGER_ORIGIN` (omit on Preview so Vercel Preview URLs auto-resolve) |
| `NEXT_PUBLIC_ACTION_LEDGER_URL` | `same-origin`                                                                        |
| `GOOGLE_CLIENT_ID`              | Optional Google OAuth client ID for `/sign-in`                                       |
| `GOOGLE_CLIENT_SECRET`          | Optional Google OAuth client secret for `/sign-in`                                   |
| `SLACK_BOT_TOKEN`               | Optional `xoxb-...` token from your Slack Model D app                                |
| `SLACK_SIGNING_SECRET`          | Optional signing secret from your Slack Model D app                                  |

When `VERCEL=1`, `/v1/orgs/:orgId/events` returns HTTP `204 No Content` after checking human org membership so `EventSource` stops without hitting 60-second serverless timeouts. Cockpit refreshes on tab focus and every 15 seconds while visible. Standalone Node and Docker deployments keep SSE streaming enabled.

## 4. Connect Slack Model D

1. Open `https://api.slack.com/apps`, choose Create New App, and choose From a manifest.
2. Paste [`docs/slack-app-manifest.yaml`](slack-app-manifest.yaml) and replace `https://YOUR_ACTION_LEDGER_ORIGIN/v1/webhooks/slack` with `https://<your-domain>/v1/webhooks/slack`.
3. Install the app to your workspace, invite the bot to your approvals channel with `/invite @Archway Action Ledger`, add `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` as sensitive Vercel Production environment variables, and redeploy Production.
4. If binding an existing organization after bootstrap, update `al_orgs` and `al_members` inside one transaction using `MIGRATION_DATABASE_URL` and set `SET LOCAL app.org_id = '<org_id>';` before updating `al_members` because `al_members` enforces `FORCE ROW LEVEL SECURITY`.

## 5. Run live smoke verification

```bash
ACTION_LEDGER_URL="https://ledger.example.com" \
ACTION_LEDGER_API_KEY="al_live_..." \
pnpm smoke:live
```

Pass `--wait-seconds=120` to pause for live Slack or Cockpit approval and consume the single-use warrant end to end. Then verify the live receipt chain offline.

```bash
ACTION_LEDGER_URL="https://ledger.example.com" \
ACTION_LEDGER_API_KEY="al_live_..." \
npx @archwayai/action-ledger receipts > live-receipts.json
npx @archwayai/action-ledger verify-receipt live-receipts.json
```
