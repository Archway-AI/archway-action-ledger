---
name: verify-autonomy-ladder
description: "Formally verify the per-(agent, action) feedback, delayed outcome rollback, drift threshold, and autonomy graduation/demotion state machine with TLA+ and /statechart. Use whenever editing evaluateAutonomyTransition, summarizeAgentAutonomy, computeAutonomyRollupTx, recordFeedback, updateActionOutcome, or Controls promotion logic."
---

# Verify autonomy ladder and feedback transitions

Model checks per-(agent, action) progression from `shadow` through `human_approved` to `policy_autonomous_capped` and `auto_demoted` across clean approvals, reinforcements, `timing_only` declines, directions, penalized corrections, delayed outcome rollbacks, and manual Controls policy updates.

## Tool choice

TLA+ with TLC checks all orders of feedback signals, delayed rollbacks, and Controls policy updates to verify graduation sign-off rules, non-penalizing `timing_only` declines, and auto-demotion enforcement.

## Coverage and sync commit

- Sync commit: `dba4cae`
- Model files:
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.tla`
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.cfg`
  - `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.view.mjs`
- Covered code:
  - `packages/core/src/schemas.ts`: `evaluateAutonomyTransition`, `summarizeAgentAutonomy`
  - `packages/server/src/hooks-service.ts`: `computeAutonomyRollupTx`, `recordFeedback`, `updateActionOutcome`
  - `packages/server/src/service.ts`: `updatePolicy`, `proposeAction`, `getExecutiveBrief`
  - `apps/cockpit/src/app/brief/page.tsx`: read-only Brief rollup display

Before checking a branch, run `git diff dba4cae..HEAD -- packages/core/src/schemas.ts packages/server/src/hooks-service.ts packages/server/src/service.ts apps/cockpit/src/app/brief/page.tsx`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `NoSilentAutoGraduation`: An action never enters `policy_autonomous_capped` without an explicit human policy promotion in Controls. A break silently grants autonomous execution without human consent.
- `ShadowNeverGraduatesDirectly`: Observed-only `shadow` actions never produce `eligible_for_graduation` without passing through `human_approved`. A break skips human review before autonomy.
- `RollbackTriggersDemotionVerdict`: Any `reverted` or `negative` outcome on an autonomous action sets the verdict to `auto_demoted` with `rollback_detected` and `requiresHumanSignoff = FALSE`. A break hides rollback regressions.
- `DriftTriggersDemotionVerdict`: Once reviewed volume reaches the drift window and edits plus penalized corrections exceed 15%, the autonomous verdict becomes `auto_demoted` with `drift_threshold_exceeded`. A break misses sustained quality drift.
- `TimingOnlyNeverPenalizes`: A `timing_only` decline never blocks graduation or counts toward drift. A break penalizes healthy agent judgment for scheduling reasons.
- `AutoDemotionRevokesAutoPolicy`: When an autonomous action's verdict becomes `auto_demoted` (`requiresHumanSignoff = FALSE`), `policyMode` must no longer remain `auto`. A break lets an auto-demoted agent keep auto-executing until a human notices Brief and edits Controls.

## Known finding at `dba4cae`

`AutoDemotionRevokesAutoPolicy` currently fails (confirmed by replaying the counterexample against `createActionLedgerService` and Postgres):

1. An action is promoted to `mode = "auto"` in `al_policies`.
2. A delayed outcome marks a completed action `reverted` (or feedback drift exceeds 15%).
3. `getExecutiveBrief` returns `verdict = { nextRung: "auto_demoted", requiresHumanSignoff: false, reason: "rollback_detected" }`.
4. However, `computeAutonomyRollupTx` is read-only and never updates `al_policies` or feeds into `evaluatePolicy`. The next `proposeAction` call still returns `status = "approved"`, `policyReason = "policy_auto_allowed"`, and mints a live execution warrant until a human manually changes Controls.

Do not weaken `AutoDemotionRevokesAutoPolicy` to hide this finding unless product policy explicitly declares `auto_demoted` advisory-only (and updates `requiresHumanSignoff` and naming to match).

## How to run

Run the pstack `/statechart` skill against `.agents/skills/verify-autonomy-ladder/model/AutonomyLadder.tla` with its sibling `.cfg` config and `.view.mjs` view, writing output to a new folder outside this repository so generated charts stay out of the checkout.

## Interpreting results and updating

- Replay any new failure path against `evaluateAutonomyTransition` in `packages/core/src/core.test.ts` or `getExecutiveBrief` plus `proposeAction` on real Postgres (`pnpm test:pg`).
- Verified mutation check: allowing `RecordCleanSignal` to set `policyMode = "auto"` without human promotion immediately breaks `NoSilentAutoGraduation` in TLC.
- Use `/maintain-formal-verification-skill` when updating this model after intentional ladder or policy-enforcement changes.

## Bounds and what is left out

- Bounds: scaled thresholds `MIN_CLEAN = 2` (production default `10`) and `MIN_DRIFT_TOTAL = 3` (production default `5`), `MAX_CLEAN = 3`, preserving exact predicates and the `> 15%` drift ratio (95 reachable states, 305 transitions).
- Left out: multi-action rollup `LIMIT 30` pagination in `computeAutonomyRollupTx`, `cleanRatePct` rounding math (covered in `packages/core/src/core.test.ts`), and JSONL export formatting.
- Hidden in view chart: `Done`, `RecordShadowClean`, and `RecordTimingOnlyDecline` self-loops are omitted from the Mermaid view so the state transitions stay concise; TLC checks all of them.
