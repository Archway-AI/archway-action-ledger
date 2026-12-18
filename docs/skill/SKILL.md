---
name: action-ledger
description: Hook Archway Action Ledger into agent CLIs, workflows, and tools to record pre-approved actions with rationale and outcomes, gate risky writes with human approval, and pull recent human feedback.
---

# Archway Action Ledger Hook Skill

Use Action Ledger to keep a human in the loop on high-risk actions, maintain a verifiable receipt log of consequential actions and decisions, and learn from human reinforcement and corrections.

## Boundaries (Never Violate)

- **Only log consequential commitments:** external writes, deploys, emails, refunds, ticket replies, merges, and meaningful decisions. Never spam Action Ledger with read-only file searches, grep calls, or raw LLM token traces.
- **Link traces by reference:** pass `runId` and `trace: { provider, traceId, spanId, url }` instead of duplicating full transcripts.
- **Agents never approve or submit human feedback:** human routes refuse machine keys with `403 agent_not_allowed`.

## Four Lifecycle Hooks

1. **Before deciding (`context` / `feedback`):**
   - Pull the last 3–5 human corrections/reinforcements as passive context (`action-ledger hook context --limit 3` or MCP `action_ledger_feedback`).
2. **Before high-risk writes (`pre` / `propose`):**
   - Call `action_ledger_propose` (or `ledger.govern(...)` / `action-ledger hook pre --enforce`).
   - If `pending_approval`, pause and surface `approvalUrl` to the human — never bypass the gate.
   - Once approved, verify the single-use `war_v1` warrant right before the side effect and settle via `action_ledger_complete`.
3. **After pre-approved or autonomous actions (`post` / `record`):**
   - Call `action_ledger_record` (or `ledger.record(...)` / `ledger.wrap(fn, { mode: "observe" })` / `action-ledger hook post --fail-open`).
   - Always include a crisp 1-sentence `rationale` explaining **why**, plus the immediate `outcome`.
4. **When delayed outcomes arrive (`outcome`):**
   - Attach downstream real-world results (`positive`, `negative`, `reverted`, metrics) via `action_ledger_outcome` or `POST /v1/actions/:id/outcome`.

## 60-Second CLI Hook Setup

```bash
export ACTION_LEDGER_URL="https://ledger.archwayai.com"
export ACTION_LEDGER_API_KEY="al_live_..."

# Print drop-in hook JSON for Claude Code or Codex
npx -y @archwayai/action-ledger hook install claude-code
npx -y @archwayai/action-ledger hook install codex
```
