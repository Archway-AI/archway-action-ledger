# Deploying Archway Action Ledger on Vercel + Neon (Single-Origin)

This guide deploys **both** the Action Ledger HTTP API (`/v1/*`, `/api/auth/*`, `/health`) and the Cockpit Decision UI (`/requests`, `/ledger`, `/brief`, `/controls`) on **one Vercel project** backed by **Neon Postgres 17** with a least-privilege `NOSUPERUSER NOBYPASSRLS` application role.

Single-origin hosting eliminates cross-site CORS preflights and third-party cookie restrictions (`SameSite=Lax` + `Sec-Fetch-Site: same-origin` work automatically).

---

## 1. Provision Neon Postgres 17 & Least-Privilege Runtime Role

Create a Neon Postgres 17 database (e.g. via the Vercel Marketplace Neon integration) and copy its owner connection string as `MIGRATION_DATABASE_URL`.

Apply the single migration once using the owner (`BYPASSRLS`) role, then create the least-privilege `al_app` runtime role:

```bash
# 1. Apply 0001_init.sql (creates tables, FORCE RLS, triggers, and SECURITY DEFINER lookups)
DATABASE_URL="$MIGRATION_DATABASE_URL" ACTION_LEDGER_MIGRATE_ONLY=1 \
  npx @archwayai/action-ledger-server@0.1.2

# 2. Create NOSUPERUSER NOBYPASSRLS runtime role (replace password with openssl rand -hex 24)
APP_DB_PASSWORD="$(openssl rand -hex 24)"
psql "$MIGRATION_DATABASE_URL" \
  -v app_role=al_app \
  -v app_password="${APP_DB_PASSWORD}" \
  -f scripts/setup-app-role.sql
```

Build your least-privilege runtime `DATABASE_URL` by swapping the user/password in `MIGRATION_DATABASE_URL` to `al_app:${APP_DB_PASSWORD}` (keep `?sslmode=require`).

## 2. Generate Secrets & Bootstrap Your First Organization (One-Shot)

Generate 32-byte secrets (store in Vercel env vars / Doppler — never commit):

```bash
export ACTION_LEDGER_AUTH_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_WARRANT_SECRET="$(openssl rand -hex 32)"
export ACTION_LEDGER_SUBJECT_PEPPER="$(openssl rand -hex 32)"
```

Run the one-shot bootstrap CLI once against the migrated database so no plaintext owner password ever lives in Vercel runtime env vars:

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

Set these Production environment variables on Vercel:

| Variable                        | Value                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                  | Least-privilege `al_app` Neon connection string (`?sslmode=require`)                   |
| `ACTION_LEDGER_SKIP_MIGRATIONS` | `1`                                                                                    |
| `ACTION_LEDGER_AUTH_SECRET`     | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_WARRANT_SECRET`  | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_SUBJECT_PEPPER`  | 64-hex random secret from Step 2                                                       |
| `ACTION_LEDGER_ORIGIN`          | `https://ledger.example.com` (your custom domain or `.vercel.app` prod URL)            |
| `COCKPIT_ORIGIN`                | Same as `ACTION_LEDGER_ORIGIN`                                                         |
| `NEXT_PUBLIC_ACTION_LEDGER_URL` | `same-origin` (routes Cockpit fetches to `/v1/*` and `/api/auth/*` on the same origin) |
| `SLACK_BOT_TOKEN`               | _(optional)_ `xoxb-...` from Slack Model D app                                         |
| `SLACK_SIGNING_SECRET`          | _(optional)_ Signing secret from Slack Model D app                                     |

## 4. Connect Slack Model D (Optional, 2 Minutes)

1. Open https://api.slack.com/apps -> **Create New App** -> **From a manifest**.
2. Paste [`docs/slack-app-manifest.yaml`](slack-app-manifest.yaml) and replace `https://action-ledger.example.com/v1/webhooks/slack` with `https://<your-domain>/v1/webhooks/slack`.
3. Install to your workspace, invite the bot into your approvals channel (`/invite @Action Ledger`), and copy `SLACK_BOT_TOKEN` + `SLACK_SIGNING_SECRET` into Vercel env vars.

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
