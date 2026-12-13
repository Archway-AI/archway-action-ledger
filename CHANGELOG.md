# Changelog

All notable changes to Archway Action Ledger (`@archwayai/action-ledger`, `@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-13

### Added

- Initial public Apache-2.0 release of **Archway Action Ledger**.
- **`@archwayai/action-ledger-core`**: RFC 8785 (JCS) canonical JSON serialization, domain-separated SHA-256 digests (`action_ledger.*.v1`), keyed PII-free `subjectRef` HMACs, typed UUIDv7 IDs, fail-closed policy/spend-cap/kill-switch evaluation, signed single-use `war_v1` execution warrants, hash-chained receipts with offline `verifyReceiptChain()` / `verifyReceiptRecord()`, 5 structured decline reason codes, and autonomy ladder transitions.
- **`@archwayai/action-ledger-server`**: Hono HTTP API, Better Auth (`1.7.29`), single Postgres 17 migration (`0001_init.sql`) with strictly fail-closed `FORCE ROW LEVEL SECURITY` on all 8 tenant tables, narrow `SECURITY DEFINER` auth lookups, `UPDATE`/`DELETE`/`TRUNCATE`-blocked `al_receipts`, per-org advisory-locked spend caps and receipt chaining, live SSE feed, receipted API key creation/revocation, `POST /v1/actions?dryRun=true` preview, and Slack Model D verdict courier (`docs/slack-app-manifest.yaml`).
- **`@archwayai/action-ledger`**: 5-line `createActionLedger` + `ledger.govern(...)` / `ledger.preview(...)` client, 1-line Vercel AI SDK / `eve` `governedTool(tool, { ledger })` wrapper, strictly agent-safe stateless MCP server (`action_ledger_propose`, `action_ledger_status`, `action_ledger_complete`, `action_ledger_receipts`), `action-ledger` CLI (`dev`, `status`, `receipts`, `verify-receipt`), and direct re-exports of offline core verifiers.
- **`apps/cockpit`**: Calm 4-screen Next.js 16 Decision UI built on public `@archwayai/ui@0.2.0` (`/requests` with live SSE auto-refresh & `outcome_unknown` reconciliation, `/ledger` with JSON export, strictly read-only `/brief`, and `/controls` with policy editor, kill switch, and API key mint/revoke).
- **Runnable examples & sandbox**: One-command `pnpm dev:demo`, `examples/vercel-eve-agent`, `examples/gorgias-cx`, `docker-compose.yml`, and `packages/server/Dockerfile`.
