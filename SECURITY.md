# Security Policy

## Reporting a Vulnerability

Please report security issues privately rather than opening a public GitHub issue:

- **GitHub Private Vulnerability Reporting:** Use _Security → Advisories → Report a vulnerability_ on `Archway-AI/archway-action-ledger`.
- **Email:** `security@archwayai.com`

We aim to acknowledge reports within 2 business days and provide a remediation timeline once reproduced.

## Security-Sensitive Invariants

- **Human-only approval boundary:** Machine API keys (`al_live_*` / `al_dev_*`) are refused (`403 agent_not_allowed`) on all human routes, and MCP exposes zero approve/decide tools.
- **CSRF & session isolation:** Cookie-authenticated mutating routes enforce strict trusted `Origin`, `Sec-Fetch-Site`, and `Content-Type: application/json` validation.
- **Digest-bound single-use warrants:** Every warrant binds `(warrantId, actionId, orgId, agentId, action, payloadSha256, issuedAt, expiresAt)` with HMAC-SHA256 and is consumed atomically once in Postgres.
- **Strictly fail-closed tenant RLS:** All 8 tenant tables enforce `FORCE ROW LEVEL SECURITY` scoped to `nullif(current_setting('app.org_id', true), '')`, returning zero rows when unset.
- **Append-only PII-free receipt chain:** `al_receipts` blocks `UPDATE`, `DELETE`, and `TRUNCATE` via Postgres triggers and stores only keyed org-scoped `subj_<32 hex>` HMAC references.
- **Slack Model D courier verification:** Interactive webhooks verify raw-body HMAC-SHA256 within a 300-second replay window, bind workspace/channel/message identity, and authorize exclusively against `al_members.slack_user_id`.
