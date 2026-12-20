# Archway Action Ledger integration and usage guide

Archway Action Ledger is a hook-in governance and receipt service. Calling applications, MCP gateways, and AI agent runtimes keep their own repositories, databases, durable timers, and third-party provider credentials without moving tables or hosting modules.

This guide covers supported integration paths, wire invariants, and production patterns for `@archwayai/action-ledger` (`v0.2.1+`, API version `2026-12-12`).

## 1. Choose an integration path

| Consumer shape                                        | Recommended option                                                           | Install                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------- |
| TypeScript service, workflow, or webhook handler      | `createActionLedger` with `ledger.govern`, `ledger.record`, or `ledger.wrap` | `pnpm add @archwayai/action-ledger`         |
| Vercel AI SDK or `eve` tool-calling agent             | `governedTool(rawTool, { ledger, ... })`                                     | `pnpm add @archwayai/action-ledger`         |
| Agent CLI (Claude Code or Codex)                      | `action-ledger hook install` (`pre`, `post`, `context`)                      | `npx @archwayai/action-ledger hook install` |
| MCP-compatible AI client                              | Agent-safe stdio MCP server (7 tools)                                        | `npx @archwayai/action-ledger mcp`          |
| Zero-dependency MCP gateway, proxy, or non-JS runtime | Machine HTTP endpoints (`/v1/*`) and `conformance/v1/vectors.json`           | None (HTTP and JSON)                        |

## 2. TypeScript SDK (`govern`, `preview`, `wrap`, `record`, `outcome`, `feedback`)

```ts
import { createActionLedger } from "@archwayai/action-ledger";

const ledger = createActionLedger({
  url: process.env.ACTION_LEDGER_URL!,
  apiKey: process.env.ACTION_LEDGER_API_KEY!,
});

// 1. Optional side-effect-free policy preview (actions:read)
const preview = await ledger.preview({
  action: "shopify.refund.create",
  target: "order:9912",
  input: { orderId: "9912", reason: "damaged_in_transit" },
  risk: "high",
  amountCents: 12500,
  currency: "USD",
});

// 2. Governed execution (propose, verify warrant, execute, complete)
const out = await ledger.govern(
  {
    action: "shopify.refund.create",
    target: "order:9912",
    subject: "customer:cus_9912",
    input: { orderId: "9912", reason: "damaged_in_transit" },
    risk: "high",
    amountCents: 12500,
    currency: "USD",
    summary: "Refund $125.00 for damaged order #9912",
    rationale: "Carrier confirmed damaged package before delivery.",
  },
  async (warrant) => {
    return shopify.createRefund("9912", { idempotencyKey: warrant.actionId });
  },
  { waitForApprovalMs: 300_000 },
);
```

- When `out.status === "pending_approval"`, the external side effect did not run. Show `out.approvalUrl` to a human or let Slack Model D post the approval card.
- When `out.status === "denied"`, policy or an active kill switch blocked execution before any provider call.
- Non-proposal authorization errors such as `403 insufficient_scope` throw `ActionLedgerRefusalError` so callers never confuse missing API key scopes with a recorded policy denial.

For pre-approved or legacy workflows, use `ledger.record(...)` or `ledger.wrap(fn, { mode: "observe" })` to log consequential actions with rationale, trace pointers, and outcomes, then attach delayed outcomes with `ledger.outcome(...)` and pull recent human coaching with `ledger.getGuidanceMarkdown(...)`.

```ts
const sendReply = ledger.wrap(rawSendReply, {
  action: "gorgias.reply.send",
  mode: "observe",
  target: (i) => `ticket:${i.ticketId}`,
  rationale: (i) => i.why,
});

await ledger.outcome(actionId, { status: "positive", summary: "Customer rated 5/5" });
const guidance = await ledger.getGuidanceMarkdown({ action: "gorgias.", limit: 3 });
```

## 3. Vercel AI SDK and `eve` agents (`governedTool`)

Wrap any mutating tool with `governedTool(...)` so agents can propose high-risk actions without executing side effects or self-approving.

```ts
import { governedTool } from "@archwayai/action-ledger/ai-sdk";

const refundTool = governedTool(rawRefundTool, {
  ledger,
  action: "shopify.refund.create",
  risk: "high",
  agentName: "eve-cx-agent",
  target: (input) => `order:${input.orderId}`,
  subject: (input) => `customer:${input.customerId}`,
  amountCents: (input) => input.amountCents,
  currency: "USD",
  summary: (input) => `Refund order ${input.orderId} (${input.reason})`,
});
```

### Rendering `<ImpactPreview />` cards in Cockpit

Cockpit's `/requests` view renders pre-approval impact summaries inside `<DecisionCard />` when `input` contains an `impactPreview` object.

```json
{
  "orderId": "9912",
  "impactPreview": {
    "eyebrow": "Commerce · Refund",
    "headline": "Issue partial refund for damaged shipment",
    "metrics": [
      { "label": "Refund Amount", "value": "$125.00", "tone": "warning" },
      { "label": "Items Affected", "value": "1 item", "tone": "neutral" }
    ],
    "trustLine": "Idempotent via warrant actionId; reversible only by manual recharge"
  }
}
```

Cockpit scrubs PII, phone numbers, UUIDs, hex hashes, and internal ID prefixes from displayed card strings and renders without error when `impactPreview` is omitted. Because `impactPreview` lives inside `input`, it is bound into `payloadSha256`.

## 4. Agent-safe MCP server (`action-ledger mcp`)

`@archwayai/action-ledger` includes a stateless stdio MCP server listed on the Official MCP Registry as `io.github.Archway-AI/action-ledger`. It exposes 7 agent-safe tools: `action_ledger_propose`, `action_ledger_record`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_outcome`, `action_ledger_feedback`, and `action_ledger_receipts`. Human approval, policy editing, human feedback write, and kill-switch release routes are excluded.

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

## 5. Raw HTTP pattern for MCP gateways and non-JS consumers

Gateways and proxies that do not install `@archwayai/action-ledger` call the machine HTTP endpoints with `Authorization: Bearer al_live_...` (or `al_dev_...`).

1. `POST /v1/actions` (`actions:write`, header `Idempotency-Key`). Check `x-archway-version: 2026-12-12` when present on `2xx` responses. Verify the returned `payloadSha256` against your local RFC 8785 canonical SHA-256 digest (`action_ledger.action_payload.v1` over `{ action, target, input, amountCents: amountCents ?? null, currency: currency ?? null }`). Use an HTTP timeout of at least 15 seconds to absorb serverless Postgres cold starts.
2. `GET /v1/actions/:id` (`actions:read`). Poll for status transitions from `pending_approval` to `approved` (with a signed `war_v1` warrant), `declined`, `denied`, `expired`, or `outcome_unknown`.
3. `POST /v1/warrants/verify` (`actions:read`). Call right before executing the external side effect so mid-flight kill switches, expirations, or replays fail closed before the side effect runs.
4. `POST /v1/actions/:id/complete` (`actions:write`). Atomically consumes the single-use warrant (`UPDATE ... WHERE consumed_at IS NULL AND expires_at > now()`) and writes `succeeded`, `failed`, or `unknown` onto `al_receipts`.
5. Optional observe and feedback endpoints. Call `POST /v1/actions/record` (`actions:write`) to log pre-approved actions without minting a warrant, `POST /v1/actions/:id/outcome` (`actions:write`) to attach delayed outcomes, and `GET /v1/feedback` (`actions:read`, `format=json|markdown|jsonl`) to read recent human coaching.

### Action naming and collision-resistant normalization

Action Ledger validates action names with this regular expression.

```text
ACTION_NAME_RE = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)+$/   (max 120 chars)
```

Both `snake_case` (`gorgias.note.add`) and `camelCase` (`linear.addComment`) dot-namespaced names are valid.

When bridging external or federated tools whose server slugs or tool names may contain hyphens, uppercase segment starts, leading digits, consecutive dots, or exceed 120 characters, follow two rules.

1. If `connect.federated.<slug>.<tool>` already matches `ACTION_NAME_RE`, stays within 120 characters, has no dots in `<slug>`, and does not end with your disambiguator suffix, send it unchanged.
2. Whenever normalization or truncation changes the raw `(serverSlug, toolName)` pair, append a deterministic hash suffix such as `_h<12 hex chars of SHA-256(JSON.stringify([serverSlug, toolName]))>` inside the 120-character limit. Distinct upstream tools such as `get-order` and `get_order`, or `GetOrder` and `getOrder`, then never collide under policy matching.

### Input and money validation ceilings

Validate these bounds locally before calling `POST /v1/actions`.

- `amountCents` and `currency` must be provided together or both omitted. `amountCents` is an integer in `[0, 100_000_000_00]`, and `currency` is a 3-letter uppercase ISO-4217 code (`^[A-Z]{3}$`).
- `agentName` must be at most 120 characters and `runId` at most 128 characters. Omit empty strings.
- Organization IDs use typed Crockford Base32 (`^org_[0-7][0-9a-hjkmnp-tv-z]{25}$`), not UUIDs.

### Safe execution window and `outcome_unknown`

Action Ledger rejects `POST /v1/actions/:id/complete` once `now >= warrant.expiresAt` (`409 warrant_expired`) and transitions uncompleted expired warrants to `outcome_unknown` for human reconciliation.

- Set `expiresInSeconds` (default `300`, max `604800` or 7 days) above your downstream provider timeout.
- Compute a local execution deadline inside `warrant.expiresAt` (`startBy <= reportBy < expiresAt`), and store completion reports in a durable local outbox (Redis or Postgres) so a restarted worker flushes before expiry.
- Report `outcome: "failed"` only when the failure occurred before dispatch with zero external side effect. On timeouts, `503` responses, or lost connections, report `outcome: "unknown"` so humans reconcile in Cockpit (`/requests`) with `confirmed_succeeded`, `confirmed_failed`, or `compensated`.

## 6. PII-free receipts, offline verification, and conformance

- Pass customer emails, user IDs, or handles in `subject`, never inside free-form receipt fields. Action Ledger stores only a keyed organization-scoped `subj_<32hex>` HMAC in `al_receipts`, keeping immutable hash chains free of raw PII.
- Export full organization history with `npx @archwayai/action-ledger receipts > receipts.json` and verify offline with `npx @archwayai/action-ledger verify-receipt receipts.json`.
- When querying filtered per-action slices (`GET /v1/receipts?actionId=<id>`), `seq` numbers may be non-contiguous across interleaved organization actions. Verify every receipt's `bodyDigest` and envelope `hash`, check `prevHash === lastHash` on adjacent `seq === lastSeq + 1` links, check single-warrant consistency, and validate the server's organization-wide `verification` envelope (`ok === true`, `errors.length === 0`, `count >= receipts.length`, `headSeq >= lastSeq`, and `headSeq === lastSeq` implies `headHash === lastHash`).
- Non-TypeScript implementations must pass all 17 vectors in [`conformance/v1/vectors.json`](../conformance/v1/vectors.json), verified in Python 3 by [`scripts/verify-conformance.py`](../scripts/verify-conformance.py).

## 7. Decline reason codes

When a human declines an action in Cockpit or Slack Model D, Action Ledger records one of 5 reason codes.

| Code                     | Meaning                                                 | Recommended consumer response                                      |
| ------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------ |
| `missing_business_rule`  | Policy or prompt lacks the relevant business constraint | Add the rule to your knowledge vault or system prompt              |
| `wrong_judgment`         | Agent chose the wrong action given valid data           | Tighten policy to `require_approval` or update the decision rubric |
| `wrong_tone_or_creative` | Content or copy missed brand voice                      | Update tone guidelines before retrying                             |
| `bad_or_stale_data`      | Action relied on outdated or incorrect upstream state   | Refresh read-path cache or check upstream data freshness           |
| `timing_only`            | Action is right, but timing is wrong                    | Reschedule without changing agent policy                           |
