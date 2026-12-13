# Archway Action Ledger

**The open-source action ledger for AI agents — approvals, spend caps, kill switches, single-use warrants, and tamper-evident receipts.**

Apache-2.0 · Zero hosted workers · Zero private dependencies · `< 90s` CI · 5-minute adoption.

## Quickstart (60 seconds)

### Option A: One-Command Local Demo (Pre-Seeded Decision Cards + Vercel `eve`)

```bash
docker compose up -d postgres
pnpm install
pnpm dev:demo
```

Then start Cockpit in another terminal:

```bash
pnpm --filter @archwayai/action-ledger-cockpit dev
```

Sign in at `http://localhost:4101/sign-in` with `demo@archway.test` / `demo-password-1234`, or boot the full Docker stack directly:

```bash
ACTION_LEDGER_BOOTSTRAP_ORG=acme \
ACTION_LEDGER_BOOTSTRAP_EMAIL=admin@acme.test \
ACTION_LEDGER_BOOTSTRAP_PASSWORD=change-me-123456 \
ACTION_LEDGER_BOOTSTRAP_PRINT_KEY=1 \
docker compose up --build
```

### Option B: TypeScript SDK (5 lines)

```ts
import { createActionLedger } from "@archwayai/action-ledger";

const ledger = createActionLedger({
  url: process.env.ACTION_LEDGER_URL!,
  apiKey: process.env.ACTION_LEDGER_API_KEY!,
});

const out = await ledger.govern(
  {
    action: "gorgias.note.add",
    target: `ticket:${ticketId}`,
    subject: `ticket:${ticketId}`,
    input: { ticketId, body: "Internal check from agent" },
    risk: "standard",
  },
  async (warrant) => gorgias.addNote(ticketId, body, { idempotencyKey: warrant.actionId }),
  { waitForApprovalMs: 300_000 },
);
```

### Option C: Vercel AI SDK / `eve` Agents (1 wrapper)

```ts
import { governedTool } from "@archwayai/action-ledger/ai-sdk";

const refundTool = governedTool(rawRefundTool, {
  ledger,
  action: "shopify.refund.create",
  risk: "high",
  agentName: "eve-cx-agent",
  target: (input) => `order:${input.orderId}`,
  amountCents: (input) => input.amountCents,
  currency: "USD",
});
```

When policy routes the tool to human approval, `governedTool` pauses without firing the side effect and returns `{ governed: "pending_approval", actionId, approvalUrl, next_action }` so the agent hands the human a Cockpit or Slack link. Agents physically cannot self-approve.

## Architecture (4 Packages)

| Package                                              | Role                                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@archwayai/action-ledger-core`](packages/core)     | RFC 8785 canonical JSON + domain-separated SHA-256, keyed `subjectRef` HMAC, typed UUIDv7 IDs, fail-closed policy/spend-cap/kill-switch engine, signed `war_v1` single-use warrants, PII-free hash-chained receipts & offline verifier         |
| [`@archwayai/action-ledger-server`](packages/server) | Hono HTTP API + Better Auth (`1.7.29`) + single Postgres migration (`0001_init.sql`: strictly fail-closed `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` auth lookups, `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`) + **Slack Model D** |
| [`@archwayai/action-ledger`](packages/sdk)           | `ledger.govern(...)`, Vercel AI SDK / `eve` `governedTool(...)`, strictly agent-safe stateless MCP server (`action_ledger_*`), and `action-ledger` CLI (`dev`, `status`, `receipts`, `verify-receipt`)                                         |
| [`apps/cockpit`](apps/cockpit)                       | Calm 4-screen Next.js 16 Decision UI built directly on public `@archwayai/ui@0.2.0`: `/requests` (live SSE Decision Cards + 5-reason decline feedback), `/ledger`, read-only `/brief`, `/controls` (Policy + Kill Switch + API keys)           |

## Core HTTP API

### Machine Endpoints (`Authorization: Bearer al_...`)

1. `POST /v1/actions` (`actions:write`; `?dryRun=true` with `actions:read` for side-effect-free `ledger.preview()`) — Propose an action (`Idempotency-Key`, optional tighten-only `requireApproval`, camelCase or snake_case dot-namespaced action names). Evaluates active kill switches, policy rules, and UTC daily spend caps under per-org locking. Returns `200` (`approved` + single-use signed `war_v1` warrant), `202` (`pending_approval` + `approvalUrl` + Slack Model D card), or `403` self-explaining refusal `{ code, message, retryable, next_action }`.
2. `POST /v1/warrants/verify` (`actions:read`) — Pre-flight warrant, action status, and kill-switch check (called by the SDK or a downstream gateway/proxy right before firing an external side effect).
3. `POST /v1/actions/:id/complete` (`actions:write`) — Atomically consumes the single-use warrant (enforcing live expiry, agent binding, and kill switches) and seals `succeeded | failed | unknown` onto the hash-chained receipt ledger. Uncompleted expired warrants automatically transition to `outcome_unknown` for human reconciliation.
4. `GET /v1/actions/:id` (`actions:read`) & `GET /v1/receipts` (`receipts:read`) — Poll action state/warrant and export PII-free hash-chained receipts verifiable offline (`action-ledger verify-receipt receipts.json`).

### Human & Courier Surfaces (Agents Explicitly Refused `403 agent_not_allowed`)

- `POST /v1/orgs/:orgId/actions/:id/decide` — Cookie-authenticated Better Auth human session + strict trusted `Origin` & `Content-Type: application/json` CSRF enforcement; binds exact `payloadSha256`.
- `POST /v1/orgs/:orgId/actions/:id/reconcile` — Human reconciliation of `outcome_unknown` actions (`confirmed_succeeded | confirmed_failed | compensated`).
- `PUT /v1/orgs/:orgId/policy`, `POST/DELETE /v1/orgs/:orgId/kill-switches`, `POST/DELETE /v1/orgs/:orgId/api-keys`, `GET /v1/orgs/:orgId/brief`, `GET /v1/orgs/:orgId/events` (live SSE).
- `POST /v1/webhooks/slack` — Slack Model D verdict courier (paste-ready manifest in [`docs/slack-app-manifest.yaml`](docs/slack-app-manifest.yaml); raw-body HMAC-SHA256, 300s replay window, workspace `team_id` + channel/message binding, server-side `al_members.slack_user_id` allowlist, escaped `mrkdwn`, `chat.update` card freezing).

## Integration Patterns

Archway Action Ledger is a pure **hook-in governance & receipt spine**. Consuming applications keep their own repository, database, runtime, durable timers, and third-party provider credentials — zero module hosting or shared DB tables required:

- **Commerce & Payments:** Wrap high-risk/money actions (refunds, discounts, price changes, subscription cancellations) in `ledger.govern(...)` (or call `POST /v1/actions` -> `POST /v1/warrants/verify` -> `POST /v1/actions/:id/complete`). Pass `amountCents` + `currency` to enforce per-action and UTC daily spend caps automatically.
- **Helpdesk / Gorgias CX:** See [`examples/gorgias-cx/index.ts`](examples/gorgias-cx/index.ts) — 60 lines, supports dry-run and live Gorgias internal notes with `Idempotency-Key: warrant.actionId`.
- **Reviews, Campaigns & Moderation:** Gate publish/hide and campaign blasts via `ledger.govern(...)`; capture the 5 structured decline reason codes (`missing_business_rule`, `wrong_judgment`, `wrong_tone_or_creative`, `bad_or_stale_data`, `timing_only`) to feed operator rules back into agent prompts.
- **Vercel `eve` / AI SDK agents:** See [`examples/vercel-eve-agent/tools.ts`](examples/vercel-eve-agent/tools.ts) and runnable [`examples/vercel-eve-agent/demo.ts`](examples/vercel-eve-agent/demo.ts) — wrap each mutating tool with `governedTool(tool, { ledger, action, target, ... })`.
- **MCP Gateways & Tool Proxies:** Point your gateway at the 4 machine endpoints (`/v1/actions`, `/v1/actions/:id`, `/v1/warrants/verify`, `/v1/actions/:id/complete`). Both camelCase and snake_case action names (`linear.addComment`, `gorgias.note.add`) and caller-side `requireApproval: true` floors are supported natively, and `@archwayai/action-ledger` re-exports `verifyWarrantToken`, `verifyReceiptChain`, and `canonicalDigest` directly so consumers only install one package.
- **Outbox & Late Completion Pattern:** Always call `POST /v1/warrants/verify` immediately before invoking an external side effect, and set `expiresInSeconds` (up to 7 days) to exceed your provider timeout. If an external call crashes or times out before `/complete`, Action Ledger automatically marks expired uncompleted warrants as `outcome_unknown` and routes them to Cockpit's Needs Resolution queue for human reconciliation (`providerRef` + note).
- **GDPR / PII Boundary:** Pass customer emails/IDs in `subject`; Action Ledger stores only a keyed org-scoped `subj_<32 hex>` HMAC in `al_receipts` so immutable hash chains remain PII-free and never need rewriting.

## Deploying to Production (Vercel + Neon or Docker)

Copy [`.env.example`](.env.example) and set `DATABASE_URL`, `ACTION_LEDGER_AUTH_SECRET`, and `ACTION_LEDGER_WARRANT_SECRET` (32+ bytes each via `openssl rand -hex 32`):

- **Database (Neon / Managed Postgres 17):** Run `@archwayai/action-ledger-server` once — `0001_init.sql` applies idempotently on startup with strictly fail-closed `FORCE ROW LEVEL SECURITY` and `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`. For production least-privilege, connect the app using a `NOSUPERUSER NOBYPASSRLS` role granted table DML and `EXECUTE` on the 4 `al_lookup_*` / `al_list_*` functions.
- **API (`@archwayai/action-ledger-server`):** Deploy `packages/server/Dockerfile` to Fly.io, Railway, Render, or any container host (`PORT=4100`, `ACTION_LEDGER_ORIGIN=https://api.example.com`, `COCKPIT_ORIGIN=https://cockpit.example.com`).
- **Cockpit (`apps/cockpit`):** Deploy directly to Vercel with Root Directory `apps/cockpit` and `NEXT_PUBLIC_ACTION_LEDGER_URL=https://api.example.com`.

## Offline Receipt Verification

```bash
action-ledger receipts > receipts.json
action-ledger verify-receipt receipts.json
```

Zero database or network access required — verifies `orgId`, gapless `seq`, `prevHash` linkage, `bodyDigest`, and envelope `hash` (including receipt `id`) using `@archwayai/action-ledger-core`.

## Engineering & Budget Gates

Run the exact CI suite locally:

```bash
pnpm verify
DATABASE_URL=postgres://... pnpm test:pg
```
