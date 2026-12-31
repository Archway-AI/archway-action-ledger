# Changelog

All notable changes to Archway Action Ledger (`@archwayai/action-ledger`, `@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.2] - 2026-12-25

### Added

- **Opt-in fail-closed Console OIDC human auth bridge (`@archwayai/action-ledger-server`)**: Added verified asymmetric Bearer JWT authentication (`RS256`, `ES256`, `EdDSA`) for `actor_kind=person` with `owner`/`admin` `org_role` alongside Better Auth sessions. Enforces strict anti-self-approval, dual-credential rejection, bounded JWKS fetching with a 30-second single-flight refresh cooldown, strict org mapping, `LEFT JOIN` user queries for `console:<sub>` audit principals, and a self-contained `ConsoleOidcJwk` type export.
- **Tenant-scoped attention summary (`GET /v1/attention`)**: Added read-only machine endpoint (`actions:read`) returning `{ orgId, pendingCount, generatedAt }` strictly scoped to the caller API key's organization, failing closed with `400` if `orgId` or `org_id` query parameters are passed.
- **Cockpit shared Archway frame, multi-org switcher, Google OAuth & formal TLA+ models**: Migrated Cockpit onto `@archwayai/ui` `AppFrame` (teal preset, `console="none"`, pre-sign-in light/dark mode switch, `Approvals` nav), added persistent multi-organization switching (`?org=` + `sessionStorage`) and conditional "Continue with Google" sign-in with trusted account linking, and checked in five TLA+ formal verification skills/models (`.agents/skills/verify-*`) plus `DESIGN.md`.

### Fixed

- **Pre-flight warrant execution lease (TLA+ finding)**: `POST /v1/warrants/verify` now atomically claims `approved -> executing` under `FOR UPDATE` (checking caller agent ownership or `actions:proxy` scope) and rejects concurrent or retried pre-flight claims with `409 warrant_already_executing`, preventing duplicate external side effects.
- **Slack approval card freeze race (TLA+ finding)**: `proposeAction` now re-checks action status in Postgres after saving `slack_channel` and `slack_ts`; if a human decided the action while the Slack card was in flight, it immediately calls `updateDecisionCard` so stale interactive buttons cannot remain active.
- **Autonomy auto-demotion enforcement (TLA+ finding)**: Added `enforceAutoDemotionTx` (with deadlock-free lock ordering `al_idem < al_policy < al_receipts`) to atomically demote `policy_autonomous_capped` `auto` rules in `al_policies` and emit `policy.updated` whenever a rollback outcome (`reverted` / `negative`) or >15% drift from penalized declines, corrections, or directions occurs.
- **Cockpit ergonomics & deep-link proof**: Fixed unbroken `.aui-mono` wrapping on mobile, avoided duplicate terminal periods in sign-in error banners, streamlined dashboard copy, and enriched deep-linked `/requests?action=` inspection cards.

### Dependencies

- Bumped `apps/cockpit` `@archwayai/ui` from `^0.12.0` to `^0.15.0`.

## [0.2.1] - 2026-12-18

### Performance

- **O(1) receipt listing & O(N) full export (`GET /v1/receipts`, `GET /v1/orgs/:orgId/receipts`)**: Eliminated redundant full-org chain scans on every paginated receipt page (previously `O(N)` per page / `O(N²)` across `exportAllReceipts()`). Listing now returns a single-transaction `O(1)` head summary by default, while `?verify=true` executes full server-side cryptographic chain verification and offline verifiers (`action-ledger receipts`, `action_ledger_receipts`, `verifyReceiptChain()`) verify the complete exported chain once in `O(N)`.
- **Collapsed hot-path SQL round trips & batched receipt appends**: Combined active policy, active kill switches, conditional daily auto-spend aggregation (skipped entirely when `amountCents` is absent or `0`), and Slack channel lookup into a single SQL query (`loadEvalContextTx`), batched multi-receipt writes (`proposeAction`, `decideAction`, `sweepOrgTx`) into a single advisory lock + single multi-row `INSERT`, and skipped unnecessary `sweepOrgTx` writes on terminal `/actions` filters (`recorded`, `succeeded`, `failed`, `denied`, `reconciled`, `attestation=agent_reported`).
- **Partial & covering Postgres indexes (`0003_perf_indexes.sql`)**: Added additive partial/covering indexes for pending approval expiry, open warrants per org, daily auto-spend `INCLUDE (amount_cents)`, org-created action/decision feeds, declined feedback lookups, and `(org_id, action_id, seq DESC)` receipt lookups.
- **3 to 4× faster `@archwayai/action-ledger-core` RFC 8785 hashing & chain verification**: Replaced per-key UTF-8 `Uint8Array` allocations and generic envelope canonicalization in `canonical.ts` and `computeReceiptHash()` with native V8 `isWellFormed()`, ASCII fast paths, and fixed-order 12-field receipt serialization with 100% bit-identical conformance across all 17 cross-language vectors.
- **Opt-in fresh-auto pre-flight skip (`ledger.govern`)**: Added optional `skipPreflightOnFreshAuto?: boolean` to `GovernOptions` (defaults to `false`) and optional `verify?: boolean` to `ledger.listReceipts()`.

## [0.2.0] - 2026-12-18

### Added

- **Hook-first capture & delayed outcomes (`0002_hooks_and_feedback.sql`)**: Added single-call `POST /v1/actions/record` (`ledger.record()` / `ledger.wrap(fn, { mode: "observe" })`) for pre-approved or legacy workflows with `rationale` ("why"), pointer-only external `trace` correlation (`{ provider, traceId, spanId, url }`), explicit receipt `attestation` (`warrant_governed | policy_auto | agent_reported`), automatic `policy_violation` flagging when active kill switches, `deny`, or explicit non-wildcard `require_approval` rules are bypassed, and `POST /v1/actions/:id/outcome` (`ledger.outcome()`) for delayed real-world aftermath.
- **Human reinforcement & passive agent guidance**: Added append-only `al_feedback` (tenant `FORCE RLS`, `403 agent_not_allowed` on human routes, strictly optional `reasonCode` & `note`), `POST /v1/orgs/:orgId/actions/:id/feedback` (`reinforce | direct | correct`), and unified `GET /v1/feedback` (`json`, concise passive `markdown`, and trace-joined `jsonl` for shadow evals / RL / DPO).
- **Agent CLI hooks, MCP tools & portable `SKILL.md`**: Added `action-ledger hook install <claude-code|codex>`, `action-ledger hook pre|post|context`, `action-ledger record`, `action-ledger feedback`, agent-safe MCP tools (`action_ledger_record`, `action_ledger_outcome`, `action_ledger_feedback`), `governedTool(..., { mode: "observe", rationale, trace })`, and `docs/skill/SKILL.md`.
- **Cockpit `@archwayai/ui@^0.10.0` Activity Review & live Autonomy Ladder**: Upgraded Cockpit to Archway New v3 (`data-ds-surface="app"`, `Instrument Sans` + `Geist Mono`, Warm Stone light + Obsidian dark toggle), added `/activity` review & 1-click coaching, wired `<EvidenceThumb />` + `Open full trace →` + policy-violation alerts in `/requests`, and replaced hardcoded Brief autonomy with live per-(agent, action) `evaluateAutonomyTransition` rollups + read-only JSONL export.

### Security & Dependencies

- Bumped `zod` `4.6.5 -> 4.6.7`, `better-auth` `1.7.29 -> 1.7.30`, and `@archwayai/ui` `^0.2.1 -> ^0.10.0`; converged `scripts/setup-app-role.sql` to grant least-privilege `SELECT, INSERT` on `al_feedback` (blocking `UPDATE`/`DELETE`).

## [0.1.3] - 2026-12-14

### Added

- **Cockpit `<ImpactPreview />` on `@archwayai/ui@^0.2.1`**: Wired deterministic pre-approval impact cards (`<DecisionCard artifact={<ImpactPreview />} />`) with strict zero-PII/phone/UUID/hash/ID-prefix scrubbing across eyebrow, headline, trust line, and impact metrics, fail-quiet 0-exception behavior, exact `packages/core` policy reason labels, ISO-4217 minor-unit currency formatting, and `#details-<id>` disclosure navigation.
- **Vercel + Neon single-origin deployment kit**: Added Next.js 16 embedded route adapters (`/health`, `/api/auth/[...all]`, `/v1/[[...route]]`) with `VERCEL_ENV=preview` vs production origin resolution, unified `trustedOrigins` across Better Auth/CORS/CSRF, `disableSse` HTTP `204` serverless handling, sanitized `503` + `cache-control: no-store` init errors, `scripts/setup-app-role.sql` (non-superuser Neon-safe least-privilege `NOSUPERUSER NOBYPASSRLS` role setup with zero dollar-quote SQLi), `pnpm bootstrap:org`, `pnpm smoke:live`, `docs/deploy-vercel-neon.md`, and `.vercelignore`.

### Fixed

- **Neon PgBouncer `-pooler` compatibility & idle error resilience**: Removed PgBouncer-incompatible startup `statement_timeout` from `createPool()` (enforcing client `query_timeout` plus transaction-local `set_config('statement_timeout', '15000', true)` inside `withOrgTx`), added `pool.on("error", ...)` logging for scale-to-zero disconnects, removed forbidden HTTP/2 `connection: keep-alive` from SSE headers, made `bootstrapOrg` fully atomic inside `withOrgTx`, and failed closed on partial Slack bootstrap env vars.

## [0.1.2] - 2026-12-13

### Added

- **Cross-language conformance suite (`conformance/v1/vectors.json`)**: Shipped language-agnostic JSON test vectors for RFC 8785 (JCS) canonicalization (including UTF-16 code-unit key sorting), domain-separated SHA-256 digests, keyed `subjectRef` HMACs, signed `war_v1` execution warrants, and multi-entry hash-chained receipt verification (positive and tamper negatives), verified in CI by both TypeScript (`core.test.ts`) and a zero-dependency Python 3 reference verifier (`scripts/verify-conformance.py`).
- **Automated `pnpm pack:check` & clean-room hygiene gate**: Added `scripts/hygiene-check.ts` into `pnpm verify` (enforcing zero local paths, zero private scopes/CGNAT IPs, SHA-pinned Actions with `persist-credentials: false`, byte-identical per-package `LICENSE`/`NOTICE`, and version parity) and promoted strict tarball consumer verification (`scripts/pack-check.ts`, `skipLibCheck: false`, zero `@types/pg`, CLI `verify-receipt`) into CI and `release.yml`.
- **Stdio MCP CLI & Official MCP Registry metadata**: Added `action-ledger mcp` stdio JSON-RPC 2.0 loop (`ping`, `notifications/initialized`, `initialize`, `tools/list`, `tools/call`), `packages/sdk/server.json` (`io.github.Archway-AI/action-ledger`), `mcpName` in `@archwayai/action-ledger`, and `.github/workflows/publish-mcp-registry.yml` (OIDC publish).

### Fixed

- **Cockpit `/requests` deep-linked actionable cards**: Preserved Approve/Decline/Reconcile controls when deep-linking (`?org=&action=`) to an actionable `pending_approval` or `outcome_unknown` action outside the initial 500-row slice.

## [0.1.1] - 2026-12-13

### Fixed

- **Packaging & Apache-2.0 attribution**: Included `LICENSE` and `NOTICE` inside all three publishable npm packages (`@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`, `@archwayai/action-ledger`), moved `@types/pg` into `@archwayai/action-ledger-server` runtime `dependencies` to prevent `TS7016` in strict TypeScript consumers, and fixed `.github/workflows/release.yml` pnpm 10 publish invocation and OIDC auth handling.
- **SSE disconnect cleanup & CORS hardening**: Added idempotent `ReadableStream.cancel()` + `AbortSignal` cleanup and 25s `: keep-alive` heartbeat on `GET /v1/orgs/:orgId/events`, wired HTTP socket abort propagation in `serveHttp()`, normalized `COCKPIT_ORIGIN` for Hono CORS, and eliminated duplicate `Vary: Origin` headers.
- **SDK 403 refusals & ambiguous provider errors**: Narrowed `POST /v1/actions` `403` handling so non-proposal refusals (such as `insufficient_scope`) throw `ActionLedgerRefusalError`, classified Node `TimeoutError` and `fetch failed` (`cause.code`) errors as `outcome: "unknown"`, and preserved the original provider error if completion reporting fails.
- **Full receipt export pagination**: Added `?afterSeq=` and `?limit=` to `/v1/receipts` and `/v1/orgs/:orgId/receipts`, added `ledger.exportAllReceipts()`, updated `action-ledger receipts` CLI and Cockpit `/ledger` export to paginate full history without 200-row truncation, and added CLI validation + `--action` offline verification.
- **Least-privilege Postgres & test safety**: Added `ACTION_LEDGER_SKIP_MIGRATIONS=1` and `--migrate-only` (`ACTION_LEDGER_MIGRATE_ONLY=1`) to `action-ledger-server`, switched `server.pg.test.ts` to a guarded disposable `TEST_DATABASE_URL`, persisted operational `reconciliation_note` on `al_warrants`, added advisory locking on policy version updates, and ran `packages/server/Dockerfile` as non-root `USER node`.
- **Slack, Cockpit & examples**: Failed closed when Slack interactive payloads omit `channel.id` or `message.ts` on Slack-posted cards, enforced strict integer Slack timestamps, honored `?org=&action=` deep links via `GET /v1/orgs/:orgId/actions/:id`, fixed live Gorgias API payload (`from_agent: true` + `sender`), added independently computed golden crypto vectors, tightened `scripts/dco-check.ts`, and cleaned `.gitignore` and docs.

## [0.1.0] - 2026-12-13

### Added

- Initial public Apache-2.0 release of **Archway Action Ledger**.
- **`@archwayai/action-ledger-core`**: RFC 8785 (JCS) canonical JSON serialization, domain-separated SHA-256 digests (`action_ledger.*.v1`), keyed PII-free `subjectRef` HMACs, typed UUIDv7 IDs, fail-closed policy/spend-cap/kill-switch evaluation, signed single-use `war_v1` execution warrants, hash-chained receipts with offline `verifyReceiptChain()` / `verifyReceiptRecord()`, 5 structured decline reason codes, and autonomy ladder transitions.
- **`@archwayai/action-ledger-server`**: Hono HTTP API, Better Auth (`1.7.29`), single Postgres 17 migration (`0001_init.sql`) with strictly fail-closed `FORCE ROW LEVEL SECURITY` on all 8 tenant tables, narrow `SECURITY DEFINER` auth lookups, `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`, per-org advisory-locked spend caps and receipt chaining, live SSE feed, receipted API key creation/revocation, `POST /v1/actions?dryRun=true` preview, and Slack Model D verdict courier (`docs/slack-app-manifest.yaml`).
- **`@archwayai/action-ledger`**: 5-line `createActionLedger` + `ledger.govern(...)` / `ledger.preview(...)` client, 1-line Vercel AI SDK / `eve` `governedTool(tool, { ledger })` wrapper, strictly agent-safe stateless MCP server (`action_ledger_propose`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_receipts`), `action-ledger` CLI (`dev`, `status`, `receipts`, `verify-receipt`), and direct re-exports of offline core verifiers.
- **`apps/cockpit`**: Calm 4-screen Next.js 16 Decision UI built on public `@archwayai/ui@0.2.0` (`/requests` with live SSE auto-refresh & `outcome_unknown` reconciliation, `/ledger` with JSON export, strictly read-only `/brief`, and `/controls` with policy editor, kill switch, and API key mint/revoke).
- **Runnable examples & sandbox**: One-command `pnpm dev:demo`, `examples/vercel-eve-agent`, `examples/gorgias-cx`, `docker-compose.yml`, and `packages/server/Dockerfile`.
