# Engineering and agent rules

Archway Action Ledger is a hook-in governance and receipt service (Apache-2.0, public `@archwayai/*` packages). Callers keep their own repositories, databases, timers, and third-party provider credentials and integrate through `@archwayai/action-ledger` or the HTTP API.

## Scope boundaries

Do not host third-party product modules, background SaaS workers, external provider credentials, or cross-application GDPR fan-out in this repository.

## Security invariants

1. Machine API keys (`al_live_*`, `al_dev_*`) cannot approve actions, reconcile outcomes, edit policies, release kill switches, or write human feedback. Only authenticated human sessions and HMAC-verified allowlisted Slack users can decide or coach.
2. Every approval and single-use warrant binds the canonical RFC 8785 SHA-256 `payload_sha256` of `{ action, target, input, amountCents, currency }`.
3. Warrants are consumed once in Postgres (`UPDATE ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *`). Expired uncompleted warrants transition to `outcome_unknown` for explicit human reconciliation.
4. Kill switches apply at propose, decide, warrant verify, and warrant consume.
5. `al_receipts` stores keyed `subject_ref` hashes instead of raw PII and stays append-only.
6. Test SQL behavior and tenant isolation against real Postgres (`pnpm test:pg`). Do not write custom in-memory Postgres mocks.

## Guides

- [Architecture and roadmap](docs/architecture-and-roadmap.md)
- [Integration guide](docs/integration-guide.md)
- [Vercel and Neon deployment](docs/deploy-vercel-neon.md)
- [Agent hook skill](docs/skill/SKILL.md)

## Design

[DESIGN.md](DESIGN.md) says how Action Ledger uses the shared Archway frame, sign-in and design rules. Read it before you change a screen.
