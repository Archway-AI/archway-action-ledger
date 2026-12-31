---
name: verify-autonomy-ladder
description: "Formally verify the per-(agent, action) feedback, delayed outcome rollback, drift threshold, and autonomy graduation/demotion state machine with TLA+ and TLC. Use whenever editing evaluateAutonomyTransition, summarizeAgentAutonomy, computeAutonomyRollupTx, recordFeedback, updateActionOutcome, or Controls promotion logic."
---

# Verify autonomy ladder and feedback transitions

Model checks per-(agent, action) progression from `shadow` through `human_approved` to `policy_autonomous_capped` and `auto_demoted` across clean approvals, reinforcements, `timing_only` declines, directions, penalized corrections, delayed outcome rollbacks, and manual Controls policy updates.

## Tool choice

TLA+ with TLC checks all orders of feedback signals, delayed rollbacks, and Controls policy updates to verify graduation sign-off rules, non-penalizing `timing_only` declines, and auto-demotion enforcement.

## Coverage and sync commit

- Sync commit: `eabd7c2`
- Model files:
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.tla`
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.cfg`
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.view.mjs`
- Covered code:
  - `packages/core/src/schemas.ts`: `evaluateAutonomyTransition`, `summarizeAgentAutonomy`
  - `packages/server/src/hooks-service.ts`: `computeAutonomyRollupTx`, `recordFeedback`, `updateActionOutcome`
  - `packages/server/src/service.ts`: `updatePolicy`, `proposeAction`, `getExecutiveBrief`
  - `apps/cockpit/src/app/brief/page.tsx`: read-only Brief rollup display

Before checking a branch, run `git diff eabd7c2..HEAD -- packages/core/src/schemas.ts packages/server/src/hooks-service.ts packages/server/src/service.ts apps/cockpit/src/app/brief/page.tsx`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `NoSilentAutoGraduation`: An action never enters `policy_autonomous_capped` without an explicit human policy promotion in Controls. A break silently grants autonomous execution without human consent.
- `ShadowNeverGraduatesDirectly`: Observed-only `shadow` actions never produce `eligible_for_graduation` without passing through `human_approved`. A break skips human review before autonomy.
- `TimingOnlyNeverPenalizes`: A `timing_only` decline never blocks graduation or counts toward drift. A break penalizes healthy agent judgment for scheduling reasons.
- `AutoDemotionRevokesAutoPolicy`: When an autonomous action's verdict becomes `auto_demoted` (`requiresHumanSignoff = FALSE`), `policyMode` must no longer remain `auto`. A break lets an auto-demoted agent keep auto-executing until a human notices Brief and edits Controls.
- `RollbackOrDriftNeverStaysAuto`: Once a human-promoted autonomous action hits a rollback or >15% drift, `enforceAutoDemotionTx` atomically downgrades `policyMode` to `require_approval` and records `systemDemoted = TRUE`.

## Status

All 6 checks (`NoSilentAutoGraduation`, `ShadowNeverGraduatesDirectly`, `TimingOnlyNeverPenalizes`, `AutoDemotionRevokesAutoPolicy`, `RollbackOrDriftNeverStaysAuto`, `NoDeadlock`) hold across all 67 reachable states and 199 transitions.

`enforceAutoDemotionTx` runs inside the rollback, feedback, and penalized-decline transactions under lock order `al_idem < al_policy < al_receipts`, downgrading the exact regressing action to `mode = "require_approval"` (without demoting unrelated sibling wildcard actions) and appending a `policy.updated` receipt (`actorId = "action-ledger.autonomy"`).

## How to run

Run the TLA+ TLC model checker against `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.tla` with its sibling `.cfg` config (keeping `.view.mjs` for optional state-graph visualization), writing generated states or charts to a folder outside this repository so build artifacts stay out of the checkout.

## Interpreting results and updating

- Replay any new failure path against `evaluateAutonomyTransition` in `packages/core/src/core.test.ts` or `getExecutiveBrief` plus `proposeAction` on real Postgres (`pnpm test:pg`).
- Verified mutation check: allowing `RecordCleanSignal` to set `policyMode = "auto"` without human promotion immediately breaks `NoSilentAutoGraduation` in TLC.
- Update the `.tla`, `.cfg`, and `.view.mjs` files, re-run TLC, and advance the sync commit whenever intentional ladder or policy-enforcement changes land.

## Bounds and what is left out

- Bounds: scaled thresholds `MIN_CLEAN = 2` (production default `10`) and `MIN_DRIFT_TOTAL = 3` (production default `5`), `MAX_CLEAN = 3`, preserving exact predicates and the `> 15%` drift ratio (67 reachable states, 199 transitions).
- Left out: multi-action rollup `LIMIT 30` pagination in `computeAutonomyRollupTx`, `cleanRatePct` rounding math (covered in `packages/core/src/core.test.ts`), and JSONL export formatting.
- Hidden in view chart: `Done`, `RecordShadowClean`, and `RecordTimingOnlyDecline` self-loops are omitted from the Mermaid view so the state transitions stay concise; TLC checks all of them.
