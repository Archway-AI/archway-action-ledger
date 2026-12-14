# Architecture, Strategy & Roadmap

## 1. Why Action Ledger Exists

AI agents have made **doing** cheap — drafting refunds, editing tickets, launching campaigns, calling federated MCP tools. Value and risk now sit in **making doing trustworthy**: defining what an agent is allowed to touch, putting a calm human in the loop when stakes are high, issuing a single-use cryptographic warrant before any external side effect fires, and leaving an offline-verifiable receipt of what happened.

Most teams get stuck between two bad extremes:

1. **No governance (raw tool calls):** Agents hold broad API keys, self-execute costly mistakes, and leave scattered vendor logs that cannot prove who approved what.
2. **Monolithic control-plane bloat:** A heavy platform tries to host every product's tables, background queues, third-party OAuth secrets, and business workflows inside one repo — leading to slow CI, migration lock-in, and painful adoption.

**Archway Action Ledger takes a third path:** a **thin, hook-in Governance & Receipt Spine** (Apache-2.0) that any service, MCP gateway, or AI agent can adopt in 5 minutes while keeping its own repository, database, timers, and provider credentials permanently.

---

## 2. Strategic Goals & Design Principles

1. **5-Minute Hook-In Adoption:** Wrap any sensitive write with `ledger.govern(...)`, `governedTool(...)`, `npx @archwayai/action-ledger mcp`, or 4 HTTP endpoints — zero schema migrations in the caller, zero shared tables.
2. **Human-Only Cryptographic Authority:** Agents can propose, poll, and report outcomes; agents physically cannot approve, decline, reconcile, or release kill switches (`403 agent_not_allowed`). Every approval binds the exact RFC 8785 canonical SHA-256 `payloadSha256`.
3. **Calm, Evidence-First Decision Surfaces:** Humans approve where they already work — a 4-screen Next.js Cockpit built on `@archwayai/ui` (`DecisionCard`, `<ImpactPreview />`, 5-reason decline feedback, read-only `/brief`) and **Slack Model D** (Slack acts strictly as a signed verdict courier, never as the authority).
4. **Honesty Under Failure (`outcome_unknown`):** Distributed writes fail ambiguously. Uncompleted expired warrants transition automatically to `outcome_unknown` and route to explicit human reconciliation — never silent success.
5. **PII-Free, Offline-Verifiable Proof:** `al_receipts` stores only keyed org-scoped `subj_<32hex>` HMACs and forms an append-only SHA-256 hash chain blocked from `UPDATE`/`DELETE`/`TRUNCATE` by Postgres triggers and verifiable offline with zero database or network access.
6. **Ruthless Scope Discipline:** Every invariant is enforced mechanically in CI (`pnpm verify`, `pnpm budget:check`, `pnpm pack:check`, `scripts/hygiene-check.ts`, and real Postgres 17 `FORCE ROW LEVEL SECURITY` tests).

---

## 3. Ownership Boundary (What Action Ledger Owns vs. Never Owns)

| Action Ledger **Owns**                                                                                        | Action Ledger **Explicitly Does NOT Own**                               |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Org & agent identity + scoped machine API keys (`al_live_*`, `al_dev_*`)                                      | Hosting third-party product modules or domain tables                    |
| Fail-closed policy rules, UTC daily spend caps, and instant kill switches                                     | Background SaaS job runners or durable workflow timers                  |
| Human-only approvals (Cockpit + Slack Model D verdict courier)                                                | Holding third-party SaaS credentials (Stripe, Shopify, Gorgias, ESPs)   |
| Signed single-use `war_v1` warrants + atomic consumption + `outcome_unknown` reconciliation                   | Cross-application GDPR erasure fan-out across external databases        |
| Append-only, PII-free, hash-chained `al_receipts` + offline verification + cross-language conformance vectors | Rewriting historical receipts or hosting multi-app analytics warehouses |

---

## 4. Non-Negotiable Security & Engineering Invariants

1. **Strict Agent/Human Separation:** Machine bearer keys cannot access `/v1/orgs/:orgId/*` human decision, policy, kill-switch, or reconciliation routes.
2. **Digest-Bound Verdicts:** Every approval and single-use `war_v1` warrant binds `payloadSha256 = sha256("action_ledger.action_payload.v1\0" + canonicalJson({ action, target, input, amountCents, currency }))`.
3. **Atomic Single-Use Warrants:** Consumed once in Postgres (`UPDATE al_warrants ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *`); replays fail with `409 warrant_already_consumed`.
4. **Instant Kill Switches:** Checked at `propose`, `decide`, `warrants/verify`, and `complete`; every engage/release writes an immutable receipt.
5. **Fail-Closed Postgres `FORCE ROW LEVEL SECURITY`:** All 8 tenant tables enforce `FORCE ROW LEVEL SECURITY` scoped by `current_setting('app.org_id', true)`. Runtime connects as a `NOSUPERUSER NOBYPASSRLS` application role (`scripts/setup-app-role.sql`), while the 4 narrow `SECURITY DEFINER` auth lookups remain owned by the `BYPASSRLS` migration role.
6. **Portable Public SDK + Cross-Language Parity:** All 3 npm packages (`@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`, `@archwayai/action-ledger`) stay pure TypeScript/ESM with zero native-toolchain requirement for consumers, backed by language-agnostic [`conformance/v1/vectors.json`](../conformance/v1/vectors.json) verified in CI against Python 3.

### Anti-Bloat Budgets (`pnpm budget:check`)

- **Workspace packages:** `<= 6` (currently `4`: `core`, `server`, `sdk`, `cockpit`)
- **Production source code:** `<= 15,000` LOC
- **SQL migrations:** `<= 10` files (currently `1`: `0001_init.sql`)
- **CI wall time:** `< 90s` target (`< 3 min` hard ceiling)
- **Dependencies:** `0` private or SSH-keyed dependencies

---

## 5. Roadmap

### Shipped — `v0.1.x` (Current: `v0.1.3` Live)

- Core engine (`@archwayai/action-ledger-core`), HTTP server + Postgres `FORCE RLS` + Slack Model D (`@archwayai/action-ledger-server`), TypeScript SDK + Vercel AI SDK `governedTool()` + stdio MCP server + CLI (`@archwayai/action-ledger`), and 4-screen Cockpit on `@archwayai/ui` with `<ImpactPreview />`.
- Single-origin Vercel + Neon PgBouncer `-pooler` deployment kit (`docs/deploy-vercel-neon.md`, `scripts/setup-app-role.sql`, `pnpm bootstrap:org`, `pnpm smoke:live`).
- 17-vector cross-language conformance suite (`conformance/v1/vectors.json`), automated `pnpm pack:check`, clean-room `hygiene-check.ts`, Official MCP Registry listing (`io.github.Archway-AI/action-ledger`), and live MCP gateway integration proof.

### Next — `v0.2` (Ecosystem Ergonomics & Multi-Channel Approval)

- Automated GitHub Actions OIDC Trusted Publishing across all 3 `@archwayai/*` packages (zero manual 2FA on patch/minor releases).
- Live Slack Model D decline-reason modal & threaded updates alongside Cockpit parity.
- Reference integration adapters and smoke fixtures for commerce, helpdesk, and campaign wedges.
- Webhook/event outbound notification hook for external audit sinks (read-only mirror of `al_receipts`, never a second authority).

### Planned — `v0.3` (Policy Depth & Autonomy Ladder Operations)

- Role-based approval routing (e.g., finance approvers for spend caps vs. ops approvers for support/content actions) and dual-approval (`quorum = 2`) for `critical` risk actions.
- Structured decline-reason analytics on `/brief` and guided autonomy-ladder promotion/demotion proposals with explicit human sign-off.
- Key rotation ergonomics for `ACTION_LEDGER_WARRANT_SECRET` (graceful dual-key verification window).

### Future — `v1.0` (Frozen Wire Contract)

- Freeze `x-archway-version` v1 wire contract, OpenAPI specification, and conformance vector suite for long-term multi-language compatibility.
- Optional native verifier CLI only if a concrete native consumer or deployment requirement justifies maintaining a second runtime alongside the pure-TS core.
