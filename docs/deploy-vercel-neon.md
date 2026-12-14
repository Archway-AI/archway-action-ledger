# Deploying Archway Action Ledger on Vercel + Neon (Single-Origin)

This guide deploys **both** the Action Ledger HTTP API (`/v1/*`, `/api/auth/*`, `/health`) and the Cockpit Decision UI (`/requests`, `/ledger`, `/brief`, `/controls`) on **one Vercel project** backed by **Neon Postgres 17** with a least-privilege `NOSUPERUSER NOBYPASSRLS` application role.

Single-origin hosting eliminates cross-site CORS preflights and third-party cookie restrictions (`SameSite=Lax` + `Sec-Fetch-Site: same-origin` work automatically).

---

## 1. Provision Neon Postgres 17 & Least-Privilege Runtime Role

Create a Neon Postgres 17 database (e.g. via the Vercel Marketplace Neon integration). Neon exposes two connection strings:

- **Direct (unpooled)** owner URL (`DATABASE_URL_UNPOOLED` / non-`-pooler` host) -> use as `MIGRATION_DATABASE_URL` for `0001_init.sql` and `setup-app-role.sql`.
- **Pooled (`-pooler`)** host -> safe for the Vercel serverless runtime `APP_DATABASE_URL` (Action Ledger avoids PgBouncer-incompatible startup parameters and enforces `statement_timeout` transaction-locally inside `withOrgTx`).

Apply the single migration once using the owner (`BYPASSRLS`) role, then create the least-privilege `al_app` runtime role (passing the password via `APP_DB_PASSWORD` env var so it never appears in `ps` / CLI `argv`):

```bash
# 0. Build workspace packages once locally
pnpm install --frozen-lockfile && pnpm build

# 1. Apply 0001_init.sql via direct owner URL (creates tables, FORCE RLS, triggers, and SECURITY DEFINER lookups)
DATABASE_URL="$MIGRATION_DATABASE_URL" ACTION_LEDGER_MIGRATE_ONLY=1 \
  pnpm --filter @archwayai/action-ledger-server exec node dist/bin.mjs --migrate-only

# 2. Create NOSUPERUSER NOBYPASSRLS runtime role (safe and idempotent to re-run under Neon's non-superuser neondb_owner)
# Note: on macOS Homebrew libpq with `?sslmode=verify-full`, export `PGSSLROOTCERT=system` so `psql` uses the OS CA bundle.
export APP_DB_PASSWORD="$(openssl rand -hex 24)"
PGSSLROOTCERT=system psql "$MIGRATION_DATABASE_URL" -v app_role=al_app -f scripts/setup-app-role.sql
```

Build your least-privilege runtime `APP_DATABASE_URL` by swapping the user/password in your **pooled (`-pooler`)** Neon URL to `al_app:${APP_DB_PASSWORD}` and keeping `?sslmode=verify-full`:

```bash
# Example shape (replace host/db with your Neon pooled endpoint):
export APP_DATABASE_URL="postgres://al_app:${APP_DB_PASSWORD}@ep-example-pooler.us-east-2.aws.neon.tech/neondb?sslmode=verify-full"
```

## 2. Generate Secrets & Bootstrap Your First Organization (One-Shot)

Generate 32-byte secrets (store in Vercel env vars / Doppler — never commit):

```bash
export ACTION_LEDGER_AUTH_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_WARRANT_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_SUBJECT_PEPPER="$(openssl rand -hex 32)"
```

Run the one-shot bootstrap CLI once against the migrated database so no plaintext owner password ever lives in Vercel runtime env vars. When binding Slack, provide **all three** `ACTION_LEDGER_BOOTSTRAP_SLACK_*` variables (or omit all three for Cockpit-only approvals):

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

Save the printed `apiKey` (`al_live_...`) in your secret manager immediately (it is shown only once).

## 3. Deploy to Vercel

Create a Vercel project pointing at this repository with:

- **Root Directory:** `apps/cockpit`
- **Framework Preset:** `Next.js`
- **Node.js Version:** `24.x`
- **Install Command:** `pnpm install --frozen-lockfile`
- **Build Command:** `cd ../.. && pnpm --filter @archwayai/action-ledger-cockpit... build` (compiles workspace `@archwayai/action-ledger-{core,server}` before `next build`)

Set these Production environment variables on Vercel:

| Variable                        | Value                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                  | Least-privilege `al_app` pooled Neon URL (`?sslmode=verify-full`)                      |
| `ACTION_LEDGER_SKIP_MIGRATIONS` | `1`                                                                                    |
| `ACTION_LEDGER_AUTH_SECRET`     | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_WARRANT_SECRET`  | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_SUBJECT_PEPPER`  | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_ORIGIN`          | `https://ledger.example.com` (omit on Preview so Vercel Preview URLs auto-resolve)     |
| `COCKPIT_ORIGIN`                | Same as `ACTION_LEDGER_ORIGIN` (omit on Preview so Preview URLs auto-resolve)          |
| `NEXT_PUBLIC_ACTION_LEDGER_URL` | `same-origin` (routes Cockpit fetches to `/v1/*` and `/api/auth/*` on the same origin) |
| `SLACK_BOT_TOKEN`               | _(optional)_ `xoxb-...` from Slack Model D app                                         |
| `SLACK_SIGNING_SECRET`          | _(optional)_ Signing secret from Slack Model D app                                     |

> **Serverless SSE note:** When `VERCEL=1`, `/v1/orgs/:orgId/events` returns HTTP `204 No Content` after verifying human org membership so `EventSource` stops cleanly without 60s function timeouts; Cockpit refreshes automatically on tab focus and every 15s while visible. Standalone Node/Docker deployments keep live SSE streaming enabled.

## 4. Connect Slack Model D (Optional, 2 Minutes)

1. Open https://api.slack.com/apps -> **Create New App** -> **From a manifest**.
2. Paste [`docs/slack-app-manifest.yaml`](slack-app-manifest.yaml) and replace `https://YOUR_ACTION_LEDGER_ORIGIN/v1/webhooks/slack` with `https://<your-domain>/v1/webhooks/slack`.
3. Install to your workspace, invite the bot into your approvals channel (`/invite @Archway Action Ledger`), and copy `SLACK_BOT_TOKEN` + `SLACK_SIGNING_SECRET` into Vercel env vars.

## 5. Run Live End-to-End Smoke Verification

```bash
ACTION_LEDGER_URL="https://ledger.example.com" \
ACTION_LEDGER_API_KEY="al_live_..." \
pnpm smoke:live
```

Add `--wait-seconds=120` to pause for live Slack/Cockpit approval and complete the single-use warrant end to end. Finally, verify the live receipt chain completely offline:

```bash
ACTION_LEDGER_URL="https://ledger.example.com" \
ACTION_LEDGER_API_KEY="al_live_..." \
npx @archwayai/action-ledger receipts > live-receipts.json
npx @archwayai/action-ledger verify-receipt live-receipts.json
```
