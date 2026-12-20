# Agent rules for Archway Action Ledger

Archway Action Ledger is a thin governance and receipt control plane (Apache-2.0, public `@archwayai/*` scope). It owns org and agent identity, policy and spend caps, kill switches, human-only approvals, single-use warrants, and tamper-evident receipts.

Do not host product modules, background SaaS workers, third-party SaaS credentials, or cross-app GDPR fan-out in this repository. Calling apps, MCP gateways, and AI agents stay in their own repositories and integrate through `@archwayai/action-ledger`.

## Hard invariants

1. **Agents never approve.** Machine API keys (`al_live_*` and `al_dev_*`) cannot call `/v1/orgs/:orgId/actions/:id/decide` or `/v1/orgs/:orgId/actions/:id/reconcile`. Only an authenticated human session or HMAC-verified allowlisted Slack user can vote.
2. **Digest-bound approvals.** Every approval and single-use warrant binds the canonical RFC 8785 SHA-256 `payload_sha256` of `{ action, target, input, amountCents, currency }`.
3. **Atomic single-use execution.** Consume warrants atomically in Postgres (`UPDATE ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *`).
4. **Instant kill switch.** Check org, agent, and action-type kill switches at `propose`, `decide`, and warrant consume, writing a receipt on every engage or release.
5. **Honest `outcome_unknown`.** Expired or uncompleted warrants transition to `outcome_unknown` and require explicit human reconciliation, never silent success.
6. **Append-only PII-free receipts.** `al_receipts` stores opaque `subject_ref` hashes chained by `(org_id, seq, prev_hash, hash)`, with Postgres triggers blocking `UPDATE`, `DELETE`, and `TRUNCATE`, verifiable offline via `verifyReceiptChain()`.
7. **Real Postgres tests only.** Test database and tenant-isolation behavior against Postgres 17. Do not build in-memory Postgres emulators.

## Verification and release boundaries

- Keep this repository public OSS only with zero private or SSH-keyed dependencies.
- Sign off every commit with `git commit -s` (DCO).
- Run `pnpm verify` (includes `budget:check` and `hygiene-check`) and `pnpm pack:check` before opening a PR.
- Reference docs: [`docs/architecture-and-roadmap.md`](docs/architecture-and-roadmap.md), [`docs/integration-guide.md`](docs/integration-guide.md), [`docs/deploy-vercel-neon.md`](docs/deploy-vercel-neon.md), and [`conformance/v1/vectors.json`](conformance/v1/vectors.json) with `scripts/verify-conformance.py`.
