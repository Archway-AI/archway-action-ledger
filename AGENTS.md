# Archway Action Ledger — Engineering & Agent Rules

Archway Action Ledger is a **thin, hook-in Governance & Receipt Control Plane** (Apache-2.0, public `@archwayai/*` scope).
It owns **WHO** (org/agent identity), **WHETHER** (policy, spend caps, kill switch, human-only approval), **SINGLE-USE WARRANTS**, and **TAMPER-EVIDENT RECEIPTS**.

It does **NOT** host product modules, run background SaaS execution workers, hold third-party SaaS credentials, or orchestrate cross-app GDPR fan-out. Calling apps, MCP gateways, and AI agents (including Vercel `eve` / AI SDK agents) stay in their own repos/runtimes and hook in via `@archwayai/action-ledger`.

## Hard Invariants (Never Weaken)

1. **Agents never approve:** Machine API keys (`al_live_*` / `al_dev_*`) cannot call `/v1/orgs/:orgId/actions/:id/decide` or `/v1/orgs/:orgId/actions/:id/reconcile`. Only an authenticated human session or HMAC-verified allowlisted Slack user can vote.
2. **Digest-bound approvals:** Every approval and single-use warrant binds the canonical RFC 8785 SHA-256 `payload_sha256` of `{ action, target, input, amountCents, currency }`.
3. **Atomic single-use execution:** Warrants are consumed atomically in Postgres (`UPDATE ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *`).
4. **Instant kill switch:** Org, agent, and action-type kill switches are checked at `propose`, `decide`, and `warrant consume`. Every engage/release writes a receipt.
5. **Honest `outcome_unknown`:** Expired/uncompleted warrants transition to `outcome_unknown` and require explicit human reconciliation—never silent success.
6. **Append-only PII-free receipts:** `al_receipts` carries opaque `subject_ref` hashes only, chained by `(org_id, seq, prev_hash, hash)` with Postgres triggers blocking `UPDATE`/`DELETE`/`TRUNCATE`, verifiable offline via `verifyReceiptChain()`.
7. **Real Postgres tests, zero memory-DB clones:** Test database and tenant-isolation behavior directly against Postgres 17. Do not build duplicate in-memory Postgres emulators.

## Anti-Bloat Ceilings (Enforced by `pnpm budget:check`)

- Workspace packages: `<= 6` (`@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`, `@archwayai/action-ledger`, `apps/cockpit`, plus optional adapter/example).
- Production source code (`packages/*/src`, `apps/*/src`): `<= 15,000` LOC.
- SQL migrations: `<= 10` files.
- CI wall time target: `< 90s` (hard ceiling `< 3 min`).
- Public OSS only: zero private or SSH-keyed dependencies.
- DCO sign-off (`git commit -s`) required on all commits.

## Key Documentation & Verification Gates

- Strategy, boundaries & roadmap: [`docs/architecture-and-roadmap.md`](docs/architecture-and-roadmap.md)
- Consumer & MCP gateway integration guide: [`docs/integration-guide.md`](docs/integration-guide.md)
- Single-origin Vercel + Neon production guide: [`docs/deploy-vercel-neon.md`](docs/deploy-vercel-neon.md)
- Cross-language conformance vectors: [`conformance/v1/vectors.json`](conformance/v1/vectors.json) + `scripts/verify-conformance.py`
- Run `pnpm verify` (typecheck, build, lint, format, unit + conformance tests, `budget:check`, `hygiene-check`) and `pnpm pack:check` before opening a PR.
