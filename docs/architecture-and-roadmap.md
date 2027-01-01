# Architecture, strategy, and roadmap

## 1. Why Action Ledger exists

AI agents draft refunds, edit support tickets, launch campaigns, and call external MCP tools at low cost. Teams need a reliable way to control what an agent may change, pause for human approval on high-risk actions, issue a single-use signed warrant before an external write runs, and verify an offline receipt afterward.

Teams often end up in one of two failure modes.

1. Raw tool calls with broad API keys let agents execute costly mistakes and scatter logs across vendors without proof of human approval.
2. Monolithic control planes pull product tables, background queues, third-party OAuth secrets, and business workflows into one repository, slowing CI and blocking adoption.

Archway Action Ledger takes a third path. It is an Apache-2.0 governance and receipt layer that any service, MCP gateway, or AI agent can adopt while keeping its own repository, database, timers, and provider credentials.

## 2. Design principles

1. Fast hook-in adoption. Wrap a mutating write with `ledger.govern(...)`, `governedTool(...)`, `ledger.wrap(...)`, `action-ledger mcp`, or the HTTP API without moving caller tables or schemas.
2. Human-only approval authority. Agents propose, observe, poll, and report outcomes. Agents cannot approve, decline, reconcile, edit policies, release kill switches, or write human feedback (`403 agent_not_allowed`). Every approval binds the RFC 8785 canonical SHA-256 `payloadSha256`.
3. Evidence-first approval interfaces. Humans review items in a 5-view Next.js Cockpit built on `@archwayai/ui` (`/requests`, `/activity`, `/ledger`, `/brief`, `/controls`) and in Slack Model D, where Slack acts as a signed verdict courier rather than an authority.
4. Honest failure tracking. Distributed writes fail ambiguously. Uncompleted expired warrants transition to `outcome_unknown` and route to human reconciliation instead of reporting success.
5. PII-free, offline-verifiable proof. `al_receipts` stores keyed organization-scoped `subj_<32hex>` HMACs in an append-only SHA-256 hash chain blocked from `UPDATE`, `DELETE`, and `TRUNCATE` by Postgres triggers. Anyone can verify an exported receipt file offline without database or network access.
6. Mechanical scope enforcement. CI enforces package, LOC, migration, dependency, clean-room hygiene, and real Postgres 18 `FORCE ROW LEVEL SECURITY` constraints via `pnpm verify`, `pnpm pack:check`, and `pnpm test:pg`.

## 3. Ownership boundary

| Action Ledger owns                                                                                       | Action Ledger does not own                                               |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Organization and agent identity plus scoped machine API keys (`al_live_*`, `al_dev_*`)                   | Third-party product modules or caller domain tables                      |
| Fail-closed policy rules, UTC daily spend caps, and instant kill switches                                | Background SaaS job runners or durable workflow timers                   |
| Human-only approvals and coaching (Cockpit and Slack Model D verdict courier)                            | Third-party SaaS credentials (Stripe, Shopify, Gorgias, email providers) |
| Signed single-use `war_v1` warrants, atomic consumption, and `outcome_unknown` reconciliation            | Cross-application GDPR erasure fan-out across external databases         |
| Append-only, PII-free, hash-chained `al_receipts`, `al_feedback`, and cross-language conformance vectors | Rewriting historical receipts or hosting multi-app analytics warehouses  |

## 4. Security and engineering invariants

1. Machine bearer keys cannot access `/v1/orgs/:orgId/*` human decision, policy, kill-switch, feedback-write, or reconciliation routes.
2. Every approval and single-use `war_v1` warrant binds `payloadSha256 = sha256("action_ledger.action_payload.v1\0" + canonicalJson({ action, target, input, amountCents, currency }))`.
3. Warrants are consumed once in Postgres (`UPDATE al_warrants ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *`). Replays fail with `409 warrant_already_consumed`.
4. Kill switches run at `propose`, `record`, `decide`, `warrants/verify`, and `complete`. Every engage and release writes a receipt.
5. Every tenant table enforces fail-closed Postgres `FORCE ROW LEVEL SECURITY` scoped by `current_setting('app.org_id', true)`. Runtime connects as a `NOSUPERUSER NOBYPASSRLS` application role (`scripts/setup-app-role.sql`), while the `SECURITY DEFINER` auth lookup functions stay owned by the `BYPASSRLS` migration role.
6. The three npm packages (`@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`, `@archwayai/action-ledger`) stay pure TypeScript ESM with no native build requirements for consumers, checked against [`conformance/v1/vectors.json`](../conformance/v1/vectors.json) in TypeScript and Python 3.

Size and clean-room limits live in [`scripts/budget-check.ts`](../scripts/budget-check.ts) and [`scripts/hygiene-check.ts`](../scripts/hygiene-check.ts).

## 5. Roadmap

### Shipped in `v0.1` and `v0.2` (current release `v0.2.2`)

- Core library (`@archwayai/action-ledger-core`), Hono HTTP server with Postgres `FORCE ROW LEVEL SECURITY` and Slack Model D (`@archwayai/action-ledger-server`), TypeScript SDK, Vercel AI SDK `governedTool`, 7-tool agent-safe stdio MCP server, and `action-ledger` CLI (`@archwayai/action-ledger`).
- Observe-first capture (`POST /v1/actions/record`, `ledger.record`, `ledger.wrap`), delayed outcome updates (`POST /v1/actions/:id/outcome`, `ledger.outcome`), pointer-only external trace links, append-only human feedback (`al_feedback`, `POST /v1/orgs/:orgId/actions/:id/feedback`, `GET /v1/feedback` in JSON, markdown, and JSONL), and Claude Code and Codex CLI hooks (`hook install`, `pre`, `post`, `context`).
- Performance release `v0.2.1` with O(1) receipt pagination, collapsed SQL evaluation round trips, batched receipt appends, covering partial indexes (`0003_perf_indexes.sql`), and faster RFC 8785 hashing.
- Reliability and Console integration release `v0.2.2` with TLA+-verified state-machine fixes (pre-flight warrant execution lease, Slack card freeze race, autonomy auto-demotion), tenant-scoped `GET /v1/attention`, opt-in fail-closed Console OIDC human auth bridge, and Cockpit on `@archwayai/ui` `AppFrame`.
- 5-view Next.js 16 Cockpit on `@archwayai/ui` (`/requests`, `/activity`, `/ledger`, `/brief`, `/controls`) with multi-organization switching, Google OAuth sign-in, `<ImpactPreview />`, `<EvidenceThumb />`, and live per-agent autonomy rollups.
- Single-origin Vercel and Neon deployment kit (`docs/deploy-vercel-neon.md`, `scripts/setup-app-role.sql`, `pnpm bootstrap:org`, `pnpm smoke:live`), 17-vector cross-language conformance suite, `pnpm pack:check`, and Official MCP Registry publishing (`io.github.Archway-AI/action-ledger`).

### Next in `v0.3` (scoped from live soak evidence)

- Automated npm OIDC Trusted Publishing across all three `@archwayai/*` packages in `.github/workflows/release.yml`.
- Slack Model D ergonomics from live use, including decline-reason modals and ephemeral expiry handling on stale approval cards.
- Role-based approval routing and dual-approval quorum for `critical` risk actions.
- Key rotation support for `ACTION_LEDGER_WARRANT_SECRET` with a dual-key verification window.
- Additional approval couriers beyond Cockpit and Slack Model D (Microsoft Teams, SMS, and email).

### Future in `v1.0`

- Freeze the `x-archway-version` v1 wire contract, OpenAPI specification, and conformance vector suite for multi-language compatibility.
- Add an optional native verifier CLI only if a concrete native consumer justifies maintaining a second runtime alongside the TypeScript core.
