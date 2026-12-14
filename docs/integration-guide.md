# Archway Action Ledger — Integration & Usage Guide

Archway Action Ledger is a **pure hook-in governance and tamper-evident receipt spine**. Consuming applications, MCP gateways, and AI agent runtimes keep their own repositories, databases, durable timers, and third-party provider credentials — zero module hosting or shared database tables required.

This guide covers every supported integration path, wire invariant, and production hardening pattern for `@archwayai/action-ledger` (`v0.1.3+`, API version `2026-12-12`).

---

## 1. Choose Your Integration Surface

| Consumer Shape                                                | Recommended Surface                                                | Install                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------- |
| TypeScript service, workflow, or webhook handler              | `createActionLedger` + `ledger.govern(...)`                        | `pnpm add @archwayai/action-ledger` |
| Vercel AI SDK / `eve` / tool-calling agent                    | `governedTool(rawTool, { ledger, ... })`                           | `pnpm add @archwayai/action-ledger` |
| MCP-compatible AI client (Claude Desktop, Cursor, etc.)       | Stateless agent-safe stdio MCP server                              | `npx @archwayai/action-ledger mcp`  |
| Zero-dependency MCP gateway, reverse proxy, or non-JS runtime | 4 machine HTTP endpoints (`/v1/*`) + `conformance/v1/vectors.json` | None (pure HTTP + JSON)             |

---

## 2. TypeScript SDK (`ledger.govern` & `ledger.preview`)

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

// 2. Governed execution (propose -> verify warrant -> execute -> complete)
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
  },
  async (warrant) => {
    // Always pass warrant.actionId as your provider's Idempotency-Key
    return shopify.createRefund("9912", { idempotencyKey: warrant.actionId });
  },
  { waitForApprovalMs: 300_000 },
);
```

- When `out.status === "pending_approval"`, the external side effect **did not run**. Surface `out.approvalUrl` to a human (or let Slack Model D deliver the approval card).
- When `out.status === "denied"`, policy or an active kill switch blocked execution before any provider call.
- Non-proposal authorization errors (such as `403 insufficient_scope`) throw `ActionLedgerRefusalError` so callers never confuse missing API key scopes with a recorded policy denial.

---

## 3. Vercel AI SDK / `eve` Agents (`governedTool`) + `<ImpactPreview />`

Wrap any mutating tool with `governedTool(...)` so agents can draft high-risk actions without ever executing side effects or self-approving:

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

### Rendering Deterministic `<ImpactPreview />` Cards in Cockpit

Cockpit's `/requests` screen renders deterministic pre-approval impact summaries inside `<DecisionCard />` when your proposal's `input` includes an optional `impactPreview` object:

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

Cockpit automatically scrubs PII, phone numbers, UUIDs, hex hashes, and internal ID prefixes from displayed card strings and fails quiet when `impactPreview` is omitted. Because `impactPreview` lives inside `input`, it is cryptographically bound into `payloadSha256`.

---

## 4. Stateless Agent-Safe MCP Server (`action-ledger mcp`)

`@archwayai/action-ledger` ships a zero-state stdio MCP server listed on the Official MCP Registry as `io.github.Archway-AI/action-ledger`. It exposes **strictly agent-safe tools** (`action_ledger_propose`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_receipts`) — human approval, policy editing, and kill-switch release routes are intentionally absent.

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

---

## 5. Raw 4-Endpoint HTTP Pattern (MCP Gateways & Non-JS Consumers)

Gateways and proxies that do not install `@archwayai/action-ledger` talk directly to 4 machine endpoints using `Authorization: Bearer al_live_...` (or `al_dev_...`):

1. **`POST /v1/actions`** (`actions:write`, header `Idempotency-Key`)
   - Check `x-archway-version: 2026-12-12` when present on `2xx` responses.
   - Verify the returned `payloadSha256` against your local RFC 8785 canonical SHA-256 digest (`action_ledger.action_payload.v1` over `{ action, target, input, amountCents: amountCents ?? null, currency: currency ?? null }`).
   - Use a `>= 15s` HTTP timeout to absorb serverless Postgres cold starts cleanly.
2. **`GET /v1/actions/:id`** (`actions:read`)
   - Poll for human verdict transitions (`pending_approval` → `approved` with signed `war_v1` warrant, `declined`, `denied`, `expired`, or `outcome_unknown`).
3. **`POST /v1/warrants/verify`** (`actions:read`)
   - Call immediately before invoking the external side effect so mid-flight kill switches, expirations, or replays fail closed before side effects fire.
4. **`POST /v1/actions/:id/complete`** (`actions:write`)
   - Atomically consumes the single-use warrant (`UPDATE ... WHERE consumed_at IS NULL AND expires_at > now()`) and seals `succeeded | failed | unknown` onto `al_receipts`.

### Action Naming & Collision-Resistant Normalization

Action Ledger enforces:

```text
ACTION_NAME_RE = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)+$/   (max 120 chars)
```

Both `snake_case` (`gorgias.note.add`) and `camelCase` (`linear.addComment`) dot-namespaced names are supported.

When bridging **external or federated tools** whose server slugs or tool names may contain hyphens, uppercase segment starts, leading digits, consecutive dots, or exceed 120 characters:

1. If `connect.federated.<slug>.<tool>` already matches `ACTION_NAME_RE`, stays `<= 120` chars, has no dots in `<slug>`, and does not end with your disambiguator pattern, send it verbatim.
2. Whenever normalization or truncation changes the raw `(serverSlug, toolName)` pair, append a deterministic hash suffix (e.g., `_h<12 hex chars of SHA-256(JSON.stringify([serverSlug, toolName]))>`) inside the 120-character ceiling. That guarantees distinct upstream tools like `get-order` vs `get_order`, `GetOrder` vs `getOrder`, or long shared-prefix names **never collide** under Action Ledger policy matching.

### Input & Money Validation Ceilings

Validate these bounds locally before sending `POST /v1/actions`:

- **`amountCents` & `currency`:** Must be provided together or both omitted. `amountCents` is an integer in `[0, 100_000_000_00]`; `currency` is a 3-letter uppercase ISO-4217 code (`^[A-Z]{3}$`).
- **`agentName` & `runId`:** Truncate or bound to `<= 120` chars (`agentName`) and `<= 128` chars (`runId`); omit empty strings.
- **Organization IDs:** Action Ledger org IDs are typed Crockford Base32 IDs (`^org_[0-7][0-9a-hjkmnp-tv-z]{25}$`), not UUIDs.

### Safe Execution Window & Honest `outcome_unknown`

Action Ledger rejects `POST /v1/actions/:id/complete` once `now >= warrant.expiresAt` (HTTP `409 warrant_expired`) and transitions uncompleted expired warrants to `outcome_unknown` for explicit human reconciliation.

- Set `expiresInSeconds` (default `300`, max `604800` / 7 days) comfortably above your downstream provider timeout.
- Compute a conservative local execution window strictly inside `warrant.expiresAt` (`startBy <= reportBy < expiresAt`), and persist completion reports in a durable local outbox (Redis/Postgres) so a crashed worker flushes before expiry.
- Report `outcome: "failed"` **only** when the failure was provably pre-dispatch (zero external side effect). On ambiguous timeouts, `503`s, or lost responses, report `outcome: "unknown"` so humans reconcile honestly via Cockpit (`/requests` Needs Resolution) with `confirmed_succeeded | confirmed_failed | compensated`.

---

## 6. PII-Free Receipts, Offline Verification & Cross-Language Conformance

- **GDPR / PII Boundary:** Always pass customer emails, user IDs, or order customer handles in `subject` (never inside free-form receipt fields). Action Ledger writes only a keyed org-scoped `subj_<32hex>` HMAC into `al_receipts`, so immutable hash chains stay PII-free by design and never require rewriting on erasure.
- **Offline Verification (`GET /v1/receipts`):**
  - Export full org history with `npx @archwayai/action-ledger receipts > receipts.json` (paginates automatically via `?afterSeq=&limit=`) and verify offline with `npx @archwayai/action-ledger verify-receipt receipts.json`.
  - When querying filtered per-action slices (`GET /v1/receipts?actionId=<id>`), `seq` numbers may be non-contiguous across interleaved org actions. Verify every receipt's `bodyDigest` and envelope `hash`, enforce `prevHash === lastHash` on adjacent `seq === lastSeq + 1` links, enforce single-warrant consistency, and verify the server's org-wide `verification` envelope (`ok === true`, `errors.length === 0`, `count >= receipts.length`, `headSeq >= lastSeq`, and `headSeq === lastSeq => headHash === lastHash`).
- **Cross-Language Vectors:** Non-TypeScript implementations MUST validate byte-exact parity against [`conformance/v1/vectors.json`](../conformance/v1/vectors.json) (17 vectors covering RFC 8785 UTF-16 code-unit key sorting, domain-separated SHA-256 digests, keyed `subjectRef` HMACs, signed `war_v1` warrants, and receipt chains; Python 3 reference verifier in [`scripts/verify-conformance.py`](../scripts/verify-conformance.py)).

---

## 7. Decline Reason Feedback Loop

When a human declines an action in Cockpit or Slack Model D, Action Ledger captures one of 5 structured reason codes:

| Code                     | Meaning                                                 | Recommended Consumer Action                                               |
| ------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| `missing_business_rule`  | Policy or prompt lacks the relevant business constraint | Promote a new business rule into your knowledge vault / system prompt     |
| `wrong_judgment`         | Agent chose the wrong action given valid data           | Tighten policy tier to `require_approval` or adjust agent decision rubric |
| `wrong_tone_or_creative` | Content/copy missed brand voice                         | Update tone/creative guidelines before re-proposing                       |
| `bad_or_stale_data`      | Action relied on outdated or incorrect upstream state   | Refresh read-path cache / verify upstream data freshness                  |
| `timing_only`            | Action is right, just not right now                     | Reschedule without altering agent policy                                  |
