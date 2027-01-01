# Archway Action Ledger

[![CI](https://github.com/Archway-AI/archway-action-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/Archway-AI/archway-action-ledger/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@archwayai/action-ledger.svg)](https://www.npmjs.com/package/@archwayai/action-ledger)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17%20%7C%2018-336791.svg)](docs/deploy-vercel-neon.md)

Open-source governance and receipt control layer for AI agents (Apache-2.0): policy rules, UTC daily spend caps, kill switches, human approvals, single-use signed warrants, observe-first hooks, human feedback, and offline-verifiable receipts.

- npm packages: [`@archwayai/action-ledger`](https://www.npmjs.com/package/@archwayai/action-ledger), [`@archwayai/action-ledger-core`](https://www.npmjs.com/package/@archwayai/action-ledger-core), [`@archwayai/action-ledger-server`](https://www.npmjs.com/package/@archwayai/action-ledger-server)
- Official MCP Registry: `io.github.Archway-AI/action-ledger` (`npx @archwayai/action-ledger mcp`)
- Guides: [Integration guide](docs/integration-guide.md), [Architecture and roadmap](docs/architecture-and-roadmap.md), [Agent hook skill](docs/skill/SKILL.md), [Vercel and Neon deployment](docs/deploy-vercel-neon.md)

## Why Action Ledger

AI agents make external writes cheap, which shifts operational risk to authorization and auditability. Action Ledger controls what an agent may change, pauses for human approval when stakes are high, issues a single-use signed warrant before the side effect executes, captures outcomes and human coaching, and writes an offline-verifiable receipt chain.

Calling apps, workflows, MCP gateways, and AI agents keep their own repositories, databases, timers, and third-party SaaS credentials. See [Architecture and roadmap](docs/architecture-and-roadmap.md) for ownership boundaries and security invariants.

## Architecture

```mermaid
flowchart LR
  Agent["AI Agent"] -->|"1. Propose"| Gate["Action Ledger Policy, Spend Cap, and Kill Switch Gate"]
  Gate -->|"Needs sign-off"| Human["Human Approval in Cockpit or Slack"]
  Human -->|"2. Approve"| Warrant["Single-Use Signed Warrant"]
  Gate -->|"Auto-allowed"| Warrant
  Warrant -->|"3. Verify and run"| Exec["External Side-Effect Execution"]
  Exec -->|"4. Consume and seal"| Receipt["Tamper-Evident Hash-Chained Receipt"]
```

## Approval couriers

Human approvals use one of two supported surfaces today.

| Surface                                                         | Status                        | How it works                                                                                                                                                                                                                                    |
| --------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Action Ledger Cockpit UI (`apps/cockpit`, `/requests`)          | Supported today               | Cookie-authenticated human review with `Origin` and `Content-Type: application/json` CSRF checks. Always available with no external chat integration.                                                                                           |
| Slack interactive messages (Model D, `POST /v1/webhooks/slack`) | Supported today               | Signed verdict courier using raw-body HMAC-SHA256 verification, a 300-second replay window, workspace/channel/message binding, and the `al_members.slack_user_id` allowlist. Slack conveys human verdicts and does not hold approval authority. |
| Microsoft Teams, SMS, and email couriers                        | Roadmap (not yet implemented) | Planned for future releases. Teams that need notifications in another channel today can subscribe to `GET /v1/orgs/:orgId/events` or poll `GET /v1/orgs/:orgId/actions` and link reviewers to `approvalUrl` in Cockpit.                         |

## Quickstart

### Local demo

```bash
docker compose up -d postgres
pnpm install
pnpm dev:demo
```

Start Cockpit in another terminal.

```bash
pnpm --filter @archwayai/action-ledger-cockpit dev
```

Sign in at `http://localhost:4101/sign-in` with `demo@archway.test` and `demo-password-1234`, or boot Postgres 18 and the API server with Docker Compose. The Compose `db-init` step applies migrations as the owner role and bootstraps the least-privilege `al_app` (`NOSUPERUSER NOBYPASSRLS`) role for `server`.

```bash
ACTION_LEDGER_BOOTSTRAP_ORG=acme \
ACTION_LEDGER_BOOTSTRAP_EMAIL=admin@acme.test \
ACTION_LEDGER_BOOTSTRAP_PASSWORD=change-me-123456 \
ACTION_LEDGER_BOOTSTRAP_PRINT_KEY=1 \
docker compose up --build
```

### TypeScript SDK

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

### Vercel AI SDK and `eve` agents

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

When policy requires human approval, `governedTool` stops before running the side effect and returns `{ governed: "pending_approval", actionId, approvalUrl, next_action }`. Agents cannot self-approve.

### Agent CLI hooks and observe mode

Hook Claude Code or Codex with zero code changes (`pre` gates risky tools, `post` logs consequential writes with rationale and trace pointers while filtering read-only tools, `context` prints recent human feedback).

```bash
npx -y @archwayai/action-ledger hook install claude-code
npx -y @archwayai/action-ledger hook install codex
```

Or wrap any TypeScript function in one call (`mode: "observe"` for pre-approved capture, `mode: "govern"` for fail-closed warrants).

```ts
const sendReply = ledger.wrap(rawSendReply, {
  action: "gorgias.reply.send",
  mode: "observe",
  target: (i) => `ticket:${i.ticketId}`,
  rationale: (i) => i.why,
});
```

### Agent-safe stdio MCP server

Connect any MCP client to `io.github.Archway-AI/action-ledger`. The server exposes 7 agent-safe tools (`action_ledger_propose`, `action_ledger_record`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_outcome`, `action_ledger_feedback`, `action_ledger_receipts`) and omits human approval, human feedback write, policy edit, and kill-switch release tools.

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

## Packages

| Package                                              | Role                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@archwayai/action-ledger-core`](packages/core)     | RFC 8785 canonical JSON, domain-separated SHA-256, keyed `subjectRef` HMAC, typed UUIDv7 IDs, fail-closed policy/spend-cap/kill-switch engine, signed `war_v1` single-use warrants, feedback/autonomy helpers, and PII-free hash-chained receipt verifier            |
| [`@archwayai/action-ledger-server`](packages/server) | Hono HTTP API, Better Auth (`1.7.30`), Postgres migrations (`0001_init.sql`, `0002_hooks_and_feedback.sql`, `0003_perf_indexes.sql`) with fail-closed `FORCE ROW LEVEL SECURITY` and append-only `al_receipts` and `al_feedback`, plus Slack Model D webhook courier |
| [`@archwayai/action-ledger`](packages/sdk)           | `ledger.govern`, `ledger.record`, `ledger.wrap`, `ledger.outcome`, `ledger.listFeedback`, Vercel AI SDK `governedTool`, 7-tool stdio MCP server, and `action-ledger` CLI                                                                                             |
| [`apps/cockpit`](apps/cockpit)                       | Next.js 16 Cockpit UI on `@archwayai/ui` with multi-organization switcher and Google OAuth: `/requests`, `/activity`, `/ledger`, `/brief`, and `/controls`                                                                                                           |

## HTTP API

### Machine endpoints (`Authorization: Bearer al_...`)

1. `POST /v1/actions` (`actions:write`; `?dryRun=true` with `actions:read` for `ledger.preview`). Propose an action under per-organization locking (`Idempotency-Key`, optional `requireApproval`). Returns `200` (`approved` with signed `war_v1` warrant), `202` (`pending_approval` with `approvalUrl` and optional Slack card), or `403` (policy/kill-switch denial or scope refusal).
2. `POST /v1/warrants/verify` (`actions:read`). Check warrant validity, action state, and active kill switches right before running an external side effect.
3. `POST /v1/actions/:id/complete` (`actions:write`). Atomically consume the single-use warrant and record `succeeded`, `failed`, or `unknown` on `al_receipts`. Expired uncompleted warrants transition to `outcome_unknown`.
4. `POST /v1/actions/record` (`actions:write`). Log a pre-approved or observed action with `rationale`, optional `trace`, and `outcome` without minting a warrant, flagging `policy_violation` if an active deny rule or kill switch matches.
5. `POST /v1/actions/:id/outcome` (`actions:write`). Attach or update delayed real-world outcomes (`succeeded`, `failed`, `positive`, `neutral`, `negative`, `reverted`) and metrics.
6. `GET /v1/actions/:id` (`actions:read`), `GET /v1/receipts` (`receipts:read`, `?afterSeq=&limit=&actionId=&verify=`), and `GET /v1/feedback` (`actions:read`, `?format=json|markdown|jsonl`). Poll action status, export hash-chained receipts, and read human coaching.

### Human and courier endpoints (machine keys receive `403 agent_not_allowed`)

- `GET /v1/orgs/:orgId/actions` and `GET /v1/orgs/:orgId/actions/:id` list actions and fetch deep-linked approval items (`?org=&action=`).
- `POST /v1/orgs/:orgId/actions/:id/decide` commits cookie-authenticated human verdicts bound to exact `payloadSha256` with `Origin` and `Content-Type: application/json` CSRF checks.
- `POST /v1/orgs/:orgId/actions/:id/reconcile` reconciles `outcome_unknown` actions (`confirmed_succeeded`, `confirmed_failed`, `compensated`) with operational notes stored on `al_warrants`.
- `POST /v1/orgs/:orgId/actions/:id/feedback` records human coaching (`reinforce`, `direct`, `correct`) with optional `reasonCode` and `note`.
- `PUT /v1/orgs/:orgId/policy`, `POST /v1/orgs/:orgId/kill-switches`, `DELETE /v1/orgs/:orgId/kill-switches/:switchId`, `POST /v1/orgs/:orgId/api-keys`, `DELETE /v1/orgs/:orgId/api-keys/:keyId`, `GET /v1/orgs/:orgId/brief`, `GET /v1/orgs/:orgId/receipts`, and `GET /v1/orgs/:orgId/events` manage organization controls and feeds.
- `POST /v1/webhooks/slack` handles Slack Model D interactive verdicts (manifest in [`docs/slack-app-manifest.yaml`](docs/slack-app-manifest.yaml); raw-body HMAC-SHA256, 300-second replay window, workspace/channel/message binding, `al_members.slack_user_id` allowlist, escaped `mrkdwn`, `chat.update` card freezing).

## Deploying to production

Copy [`.env.example`](.env.example) and set `DATABASE_URL`, `ACTION_LEDGER_AUTH_SECRET`, and `ACTION_LEDGER_WARRANT_SECRET` (32+ bytes each via `openssl rand -hex 32`).

- Follow [`docs/deploy-vercel-neon.md`](docs/deploy-vercel-neon.md) for single-origin Vercel and Neon Postgres deployment with `scripts/setup-app-role.sql`, `pnpm bootstrap:org`, and `pnpm smoke:live`.
- For standalone containers, deploy `packages/server/Dockerfile` (runs as non-root `node`) and `apps/cockpit` under the same parent site so `SameSite=Lax` cookies and `Sec-Fetch-Site: same-site` CSRF checks apply.

## Offline receipt verification

```bash
npx @archwayai/action-ledger receipts > receipts.json
npx @archwayai/action-ledger verify-receipt receipts.json
```

Verification runs without database or network access and checks `orgId`, gapless `seq`, `prevHash` linkage, `bodyDigest`, and envelope `hash` using `@archwayai/action-ledger-core`.

## Documentation

- [Integration guide](docs/integration-guide.md)
- [Architecture and roadmap](docs/architecture-and-roadmap.md)
- [Vercel and Neon deployment](docs/deploy-vercel-neon.md)
- [Agent hook skill](docs/skill/SKILL.md)
- [Slack Model D manifest](docs/slack-app-manifest.yaml)
- [Cross-language conformance vectors](conformance/v1/vectors.json)
- [Changelog](CHANGELOG.md), [Security policy](SECURITY.md), [Contributing](CONTRIBUTING.md)

## Verification

Run the CI suite locally. Use a disposable database ending in `_test` or `-test` for `TEST_DATABASE_URL` because the integration suite truncates tables during setup.

```bash
pnpm verify
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/archway_action_ledger_test pnpm test:pg
```
