# Archway Action Ledger

**The open-source action ledger for AI agents — approvals, spend caps, kill switches, single-use warrants, and tamper-evident receipts.**

Apache-2.0 · Zero hosted workers · Zero private dependencies · `< 90s` CI · 5-minute adoption.

- **npm:** [`@archwayai/action-ledger`](https://www.npmjs.com/package/@archwayai/action-ledger) · [`@archwayai/action-ledger-core`](https://www.npmjs.com/package/@archwayai/action-ledger-core) · [`@archwayai/action-ledger-server`](https://www.npmjs.com/package/@archwayai/action-ledger-server)
- **Official MCP Registry:** `io.github.Archway-AI/action-ledger` (`npx @archwayai/action-ledger mcp`)
- **Guides:** [Integration & Usage Guide](docs/integration-guide.md) · [Architecture, Strategy & Roadmap](docs/architecture-and-roadmap.md) · [Agent Hook Skill](docs/skill/SKILL.md) · [Deploy on Vercel + Neon](docs/deploy-vercel-neon.md)

## Why Action Ledger

AI agents make **execution** cheap, which moves risk to **trust**: knowing what an agent is allowed to change, pausing for a calm human decision when stakes are high, verifying a single-use warrant right before the external side effect fires, and producing an offline-verifiable receipt afterward.

Action Ledger is a **thin, hook-in governance and receipt control plane**. Your apps, workflows, MCP gateways, and AI agents keep their own repositories, databases, durable timers, and third-party SaaS credentials permanently — and adopt governance in 5 lines without moving tables or running a monolithic module host. See [Architecture, Strategy & Roadmap](docs/architecture-and-roadmap.md) for invariants, non-goals, and versioned milestones.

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

Sign in at `http://localhost:4101/sign-in` with `demo@archway.test` / `demo-password-1234`, or boot Postgres + the API server via Docker Compose (then start Cockpit separately as above):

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

const ticketId = "48291";
const body = "Internal check from agent";

const out = await ledger.govern(
  {
    action: "gorgias.note.add",
    target: `ticket:${ticketId}`,
    subject: `ticket:${ticketId}`,
    input: { ticketId, body },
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

### Option D: Agent CLI Hooks (Claude Code, Codex — 60 seconds)

Hook existing agent CLIs with zero code changes (`pre` gates risky tools, `post` logs consequential writes with rationale & trace pointers while filtering read-only noise, `context` pulls recent human feedback):

```bash
npx -y @archwayai/action-ledger hook install claude-code
npx -y @archwayai/action-ledger hook install codex
```

Or wrap any existing TypeScript function in 1 line (`mode: "observe"` for pre-approved capture, `mode: "govern"` for fail-closed human warrants):

```ts
const sendReply = ledger.wrap(rawSendReply, {
  action: "gorgias.reply.send",
  mode: "observe",
  target: (i) => `ticket:${i.ticketId}`,
  rationale: (i) => i.why,
});
```

### Option E: Agent-Safe Stdio MCP Server (`io.github.Archway-AI/action-ledger`)

Connect any MCP client directly to the strictly agent-safe stdio MCP server (exposes `action_ledger_propose`, `action_ledger_record`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_outcome`, `action_ledger_feedback`, and `action_ledger_receipts` — never human approval, write-feedback, or kill-switch release routes):

```json
{
  "mcpServers": {
    "action-ledger": {
      "command": "npx",
      "args": ["-y", "@archwayai/action-ledger", "mcp"],
      "env": {
        "ACTION_LEDGER_URL": "https://ledger.example.com",
        "ACTION_LEDGER_API_KEY": "al_live_..."
      }
    }
  }
}
```

## Architecture (4 Packages)

| Package                                              | Role                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@archwayai/action-ledger-core`](packages/core)     | RFC 8785 canonical JSON + domain-separated SHA-256, keyed `subjectRef` HMAC, typed UUIDv7 IDs, fail-closed policy/spend-cap/kill-switch engine, signed `war_v1` single-use warrants, PII-free hash-chained receipts & offline verifier                                                                               |
| [`@archwayai/action-ledger-server`](packages/server) | Hono HTTP API + Better Auth (`1.7.30`) + Postgres migrations (`0001_init.sql`, `0002_hooks_and_feedback.sql`: strictly fail-closed `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` auth lookups, `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`) + **Slack Model D**                                              |
| [`@archwayai/action-ledger`](packages/sdk)           | `ledger.govern(...)`, `ledger.record(...)`, `ledger.wrap(...)`, `ledger.outcome(...)`, Vercel AI SDK / `eve` `governedTool(...)`, strictly agent-safe stateless MCP server (`action_ledger_*`), and `action-ledger` CLI (`hook`, `record`, `feedback`, `dev`, `status`, `receipts`, `verify-receipt`)                |
| [`apps/cockpit`](apps/cockpit)                       | Calm Next.js 16 Decision Inbox & Activity Review UI built on public `@archwayai/ui@0.10.0`: `/requests` (Needs you + policy alerts + `<EvidenceThumb />` + `<ImpactPreview />`), `/activity` (What / Why / Outcomes + 1-click coaching), `/ledger`, read-only `/brief` (Autonomy Ladder + JSONL export), `/controls` |

## Core HTTP API

### Machine Endpoints (`Authorization: Bearer al_...`)

1. `POST /v1/actions` (`actions:write`; `?dryRun=true` with `actions:read` for side-effect-free `ledger.preview()`) — Propose an action (`Idempotency-Key`, optional tighten-only `requireApproval`, camelCase or snake_case dot-namespaced action names). Evaluates active kill switches, policy rules, and UTC daily spend caps under per-org locking. Returns `200` (`approved` + single-use signed `war_v1` warrant), `202` (`pending_approval` + `approvalUrl` + Slack Model D card), `403` denied proposal (`{ action, receipt, replayed }` when policy or kill switch denies), or `403` refusal envelope (`{ code, message, retryable, next_action }` for authz/scope errors such as `insufficient_scope`).
2. `POST /v1/warrants/verify` (`actions:read`) — Pre-flight warrant, action status, and kill-switch check (called by the SDK or a downstream gateway/proxy right before firing an external side effect).
3. `POST /v1/actions/:id/complete` (`actions:write`) — Atomically consumes the single-use warrant (enforcing live expiry, agent binding, and kill switches) and seals `succeeded | failed | unknown` onto the hash-chained receipt ledger. Uncompleted expired warrants automatically transition to `outcome_unknown` for human reconciliation.
4. `GET /v1/actions/:id` (`actions:read`) & `GET /v1/receipts` (`receipts:read`; supports `?afterSeq=&limit=` and `?actionId=`) — Poll action state/warrant and export the complete PII-free hash-chained receipt log verifiable offline (`npx @archwayai/action-ledger verify-receipt receipts.json`).

### Human & Courier Surfaces (Agents Explicitly Refused `403 agent_not_allowed`)

- `GET /v1/orgs/:orgId/actions` & `GET /v1/orgs/:orgId/actions/:id` — List actions and fetch deep-linked approval items (`?org=&action=`).
- `POST /v1/orgs/:orgId/actions/:id/decide` — Cookie-authenticated Better Auth human session + strict trusted `Origin` & `Content-Type: application/json` CSRF enforcement; binds exact `payloadSha256`.
- `POST /v1/orgs/:orgId/actions/:id/reconcile` — Human reconciliation of `outcome_unknown` actions (`confirmed_succeeded | confirmed_failed | compensated`), storing operational notes on `al_warrants` outside immutable `al_receipts`.
- `PUT /v1/orgs/:orgId/policy`, `POST /v1/orgs/:orgId/kill-switches`, `DELETE /v1/orgs/:orgId/kill-switches/:switchId`, `POST /v1/orgs/:orgId/api-keys`, `DELETE /v1/orgs/:orgId/api-keys/:keyId`, `GET /v1/orgs/:orgId/brief`, `GET /v1/orgs/:orgId/receipts` (`?afterSeq=&limit=`), `GET /v1/orgs/:orgId/events` (live SSE with 25s keep-alive).
- `POST /v1/webhooks/slack` — Slack Model D verdict courier (paste-ready manifest in [`docs/slack-app-manifest.yaml`](docs/slack-app-manifest.yaml); raw-body HMAC-SHA256, 300s replay window, workspace `team_id` + channel/message binding, server-side `al_members.slack_user_id` allowlist, escaped `mrkdwn`, `chat.update` card freezing).

## Integration Patterns

Archway Action Ledger is a pure **hook-in governance & receipt spine**. Consuming applications keep their own repository, database, runtime, durable timers, and third-party provider credentials — zero module hosting or shared DB tables required (see the full [**Integration & Usage Guide**](docs/integration-guide.md) for code examples, collision-resistant MCP action naming, `<ImpactPreview />` cards, and outbox/reconciliation patterns):

- **Commerce & Payments:** Wrap high-risk/money actions (refunds, discounts, price changes, subscription cancellations) in `ledger.govern(...)` (or call `POST /v1/actions` -> `POST /v1/warrants/verify` -> `POST /v1/actions/:id/complete`). Pass `amountCents` + `currency` to enforce per-action and UTC daily spend caps automatically.
- **Helpdesk / Gorgias CX:** See [`examples/gorgias-cx/index.ts`](examples/gorgias-cx/index.ts) — 60 lines, supports dry-run and live Gorgias internal notes with `Idempotency-Key: warrant.actionId`.
- **Reviews, Campaigns & Moderation:** Gate publish/hide and campaign blasts via `ledger.govern(...)`; capture the 5 structured decline reason codes (`missing_business_rule`, `wrong_judgment`, `wrong_tone_or_creative`, `bad_or_stale_data`, `timing_only`) to feed operator rules back into agent prompts.
- **Vercel `eve` / AI SDK agents:** See [`examples/vercel-eve-agent/tools.ts`](examples/vercel-eve-agent/tools.ts) and runnable [`examples/vercel-eve-agent/demo.ts`](examples/vercel-eve-agent/demo.ts) — wrap each mutating tool with `governedTool(tool, { ledger, action, target, ... })`.
- **MCP Gateways & Tool Proxies:** Point your gateway at the 4 machine endpoints (`/v1/actions`, `/v1/actions/:id`, `/v1/warrants/verify`, `/v1/actions/:id/complete`). Both camelCase and snake_case action names (`linear.addComment`, `gorgias.note.add`) and caller-side `requireApproval: true` floors are supported natively, and `@archwayai/action-ledger` re-exports `verifyWarrantToken`, `verifyReceiptChain`, and `canonicalDigest` directly so consumers only install one package.
- **Outbox & Late Completion Pattern:** Always call `POST /v1/warrants/verify` immediately before invoking an external side effect, and set `expiresInSeconds` (up to 7 days) to exceed your provider timeout. If an external call crashes or times out before `/complete`, Action Ledger automatically marks expired uncompleted warrants as `outcome_unknown` and routes them to Cockpit's Needs Resolution queue for human reconciliation (`providerRef` + note).
- **GDPR / PII Boundary:** Pass customer emails/IDs in `subject`; Action Ledger stores only a keyed org-scoped `subj_<32 hex>` HMAC in `al_receipts` so immutable hash chains remain PII-free and never need rewriting.

## Deploying to Production (Vercel + Neon or Docker)

Copy [`.env.example`](.env.example) and set `DATABASE_URL`, `ACTION_LEDGER_AUTH_SECRET`, and `ACTION_LEDGER_WARRANT_SECRET` (32+ bytes each via `openssl rand -hex 32`):

- **Vercel + Neon (Single-Origin, Recommended):** Follow [`docs/deploy-vercel-neon.md`](docs/deploy-vercel-neon.md) to deploy both Cockpit and `/v1/*` API on one Vercel project (`NEXT_PUBLIC_ACTION_LEDGER_URL=same-origin`) backed by Neon Postgres 17 + `scripts/setup-app-role.sql` + `pnpm bootstrap:org` + `pnpm smoke:live`.
- **Database (Neon / Managed Postgres 17):** Apply `0001_init.sql` once using a `BYPASSRLS` (or superuser) migration owner role (`ACTION_LEDGER_MIGRATE_ONLY=1 npx @archwayai/action-ledger-server`) — `0001_init.sql` enables strictly fail-closed `FORCE ROW LEVEL SECURITY` and `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`. Because `FORCE RLS` applies even to table owners, the 4 `SECURITY DEFINER` auth lookup functions (`al_lookup_*` / `al_list_*`) must remain owned by that `BYPASSRLS` migration role. Run `scripts/setup-app-role.sql` and connect the running server using the least-privilege `NOSUPERUSER NOBYPASSRLS` application role with `ACTION_LEDGER_SKIP_MIGRATIONS=1`.
- **API (`@archwayai/action-ledger-server`):** Deploy `packages/server/Dockerfile` (runs non-root as `node`) to Fly.io, Railway, Render, or any container host (`PORT=4100`, `ACTION_LEDGER_ORIGIN=https://api.example.com`, `COCKPIT_ORIGIN=https://cockpit.example.com`). Host API and Cockpit under the same parent site so `SameSite=Lax` session cookies and `Sec-Fetch-Site: same-site` CSRF checks work cleanly.
- **Cockpit (`apps/cockpit`):** Deploy directly to Vercel with Root Directory `apps/cockpit` and `NEXT_PUBLIC_ACTION_LEDGER_URL=https://api.example.com`.

## Offline Receipt Verification

```bash
npx @archwayai/action-ledger receipts > receipts.json
npx @archwayai/action-ledger verify-receipt receipts.json
```

Zero database or network access required — verifies `orgId`, gapless `seq`, `prevHash` linkage, `bodyDigest`, and envelope `hash` (including receipt `id`) using `@archwayai/action-ledger-core`.

## Documentation & Guides

- [**Integration & Usage Guide (`docs/integration-guide.md`)**](docs/integration-guide.md) — SDK, Vercel AI SDK / `eve`, MCP server, raw 4-endpoint HTTP gateways, collision-resistant action naming, `<ImpactPreview />`, outbox/reconciliation, and decline-reason feedback loops.
- [**Architecture, Strategy & Roadmap (`docs/architecture-and-roadmap.md`)**](docs/architecture-and-roadmap.md) — design goals, ownership boundaries (what Action Ledger owns vs. never owns), security invariants, anti-bloat ceilings, and `v0.1`–`v1.0` roadmap.
- [**Deploy on Vercel + Neon (`docs/deploy-vercel-neon.md`)**](docs/deploy-vercel-neon.md) — single-origin production setup with least-privilege `NOSUPERUSER NOBYPASSRLS` Postgres role (`scripts/setup-app-role.sql`), `pnpm bootstrap:org`, and `pnpm smoke:live`.
- [**Slack Model D Manifest (`docs/slack-app-manifest.yaml`)**](docs/slack-app-manifest.yaml) — paste-ready Slack verdict courier configuration.
- [**Cross-Language Conformance (`conformance/v1/vectors.json`)**](conformance/v1/vectors.json) — 17 language-agnostic JSON vectors verified in CI by TypeScript and Python 3 (`scripts/verify-conformance.py`).
- [**Changelog**](CHANGELOG.md) · [**Security Policy**](SECURITY.md) · [**Contributing**](CONTRIBUTING.md)

## Engineering & Budget Gates

Run the exact CI suite locally (use a **disposable** database whose name ends in `_test` or `-test` for `TEST_DATABASE_URL`, as the integration suite truncates tables during setup):

```bash
pnpm verify
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/archway_action_ledger_test pnpm test:pg
```
