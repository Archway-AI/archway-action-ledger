---
name: action-ledger
description: Hook Archway Action Ledger into agent CLIs, workflows, and tools to record pre-approved actions with rationale and outcomes, gate risky writes with human approval, and pull recent human feedback.
---

# Archway Action Ledger hook skill

Use Action Ledger to gate high-risk writes with human approval, record consequential actions with rationale and outcomes, and read recent human coaching before acting.

## Boundaries

- Log consequential commitments only. Record external writes, deploys, emails, refunds, ticket replies, merges, and decisions. Do not log read-only file reads, grep calls, or raw LLM token traces.
- Link external traces by reference. Pass `runId` and `trace: { provider, traceId, spanId, url }` instead of copying full transcripts.
- Agents cannot approve actions or submit human feedback.

## Four lifecycle hooks

1. Before deciding (`context` or `feedback`), read the last 3 to 5 human corrections or reinforcements with `action-ledger hook context --limit 3` or the `action_ledger_feedback` MCP tool.
2. Before a high-risk write (`pre` or `propose`), call `action_ledger_propose`, `ledger.govern(...)`, or `action-ledger hook pre --enforce`. If the response is `pending_approval`, stop and show `approvalUrl` to the human. After approval, verify the single-use `war_v1` warrant before executing the side effect and settle it with `action_ledger_complete`.
3. After a pre-approved or autonomous action (`post` or `record`), call `action_ledger_record`, `ledger.record(...)`, `ledger.wrap(fn, { mode: "observe" })`, or `action-ledger hook post --fail-open`. Include a one-sentence `rationale` explaining why and the immediate `outcome`.
4. When delayed outcomes arrive (`outcome`), attach downstream results (`positive`, `negative`, `reverted`, and metrics) with `action_ledger_outcome` or `POST /v1/actions/:id/outcome`.

## CLI hook setup

```bash
export ACTION_LEDGER_URL="https://ledger.archwayai.com"
export ACTION_LEDGER_API_KEY="al_live_..."

# Print drop-in hook JSON for Claude Code or Codex
npx -y @archwayai/action-ledger hook install claude-code
npx -y @archwayai/action-ledger hook install codex
```
