---
name: verify-action-warrant-lifecycle
description: "Formally verify the Action Ledger action approval, single-use warrant, kill switch, expiry sweep, execution, and reconciliation state machine with TLA+ and /statechart. Use whenever editing action lifecycle transitions, warrant verification or consumption, kill switch checks, sweepOrgTx, reconcileAction, or SDK govern()."
---

# Verify action and warrant lifecycle

Model checks every interleaving of action proposal, human approval or decline, kill switch toggles, expiry sweeps, pre-flight warrant checks, external side-effect execution, atomic warrant consumption, and human reconciliation.

## Tool choice

TLA+ with TLC checks all interleavings across concurrent workers, kill switch toggles, and expiry sweeps up to the model bound. Unit tests check individual happy and error paths, while TLC checks concurrent races between `verifyWarrantPreFlight`, `fn(warrant)`, `completeAction`, `engageKillSwitch`, and `sweepOrgTx`.

## Coverage and sync commit

- Sync commit: `dba4cae`
- Model files:
  - `.agents/skills/verify-action-warrant-lifecycle/model/ActionWarrantLifecycle.tla`
  - `.agents/skills/verify-action-warrant-lifecycle/model/ActionWarrantLifecycle.cfg`
  - `.agents/skills/verify-action-warrant-lifecycle/model/ActionWarrantLifecycle.view.mjs`
- Covered code:
  - `packages/server/src/service.ts`: `proposeAction`, `decideAction`, `verifyWarrantPreFlight`, `completeAction`, `reconcileAction`, `sweepOrgTx`, `getActionForAgent`
  - `packages/core/src/warrant.ts`: `signWarrant`, `verifyWarrantToken`
  - `packages/sdk/src/client.ts`: `govern`
  - `packages/server/src/db/migrations/0001_init.sql`: `al_actions`, `al_decisions`, `al_warrants`

Before checking a branch, run `git diff dba4cae..HEAD -- packages/server/src/service.ts packages/core/src/warrant.ts packages/sdk/src/client.ts packages/server/src/db/migrations/0001_init.sql`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `SingleWarrantConsumption`: A warrant is consumed in Postgres at most once. A break allows duplicate receipt consumption on the same warrant.
- `NoExecutionWithoutAuthority`: External execution and warrant consumption never happen unless policy auto-allowed the action or a human approved it. A break executes unauthorized side effects.
- `NoCompletionWhenDeniedOrExpired`: Denied, declined, or expired actions never execute or seal a consumed warrant. A break lets a refused or timed-out action run.
- `ReconcileOnlyAfterApproved`: Human reconciliation runs only after an approved action enters `outcome_unknown`. A break lets an unapproved action reach `reconciled`.
- `NoDoubleSideEffect`: The external side effect `fn(warrant)` runs at most once per action. A break fires a real-world write (such as a refund or payout) twice even if the second `completeAction` returns `409`.

## Known finding at `dba4cae`

`NoDoubleSideEffect` currently fails (confirmed by replaying the counterexample against `createActionLedgerService` and Postgres):

1. Agent proposes an auto-allowed action (`status = "approved"`, open warrant).
2. Worker 1 calls `verifyWarrantPreFlight` (`POST /v1/warrants/verify`), which runs a read-only `SELECT` without claiming a lease or moving `status` to `executing`.
3. Worker 1 runs the external side effect `fn(warrant)` (`effectCount = 1`).
4. Before Worker 1 calls `completeAction`, Worker 2 fetches the same unconsumed warrant via `getActionForAgent` (or idempotent replay) and also passes `verifyWarrantPreFlight`.
5. Worker 2 runs `fn(warrant)` a second time (`effectCount = 2`). Worker 1 seals `succeeded`; Worker 2 receives `409 warrant_already_consumed` after the second side effect already ran.

A related path occurs if a kill switch engages after `fn(warrant)` ran: `completeAction` returns `409 kill_switch_active` leaving `warrant` open, so releasing the switch before expiry allows a retry to run `fn(warrant)` again.

Do not weaken `NoDoubleSideEffect` to hide this finding. If a code change fixes it (for example, an atomic pre-execution lease transition `approved` to `executing` in `verifyWarrantPreFlight`), update the model to reflect that exact atomic SQL transition and recheck.

## How to run

Run the pstack `/statechart` skill against `.agents/skills/verify-action-warrant-lifecycle/model/ActionWarrantLifecycle.tla` with its sibling `.cfg` config and `.view.mjs` view, writing output to a new folder outside this repository so generated charts stay out of the checkout.

## Interpreting results and updating

- If a previously holding invariant breaks after a code change, replay the shortest path from `/statechart` against `createActionLedgerService` and real Postgres (`pnpm test:pg`).
- If the replay reproduces the break, it is a real bug in the code.
- If the replay does not reproduce, inspect whether a model action split or merged what Postgres runs inside one `FOR UPDATE` transaction, fix the model to match the code, and re-run `/statechart`.
- Verified mutation check: removing `warrant = "open"` from `Worker2CompleteSucceeded` breaks `SingleWarrantConsumption` in TLC.
- Use `/maintain-formal-verification-skill` when bringing this model back in step after intentional lifecycle changes.

## Bounds and what is left out

- Bounds: single action, 2 worker attempts, `MAX_EFFECTS = 2` (218 reachable states, 507 transitions).
- Left out: cryptographic HMAC forgery of `war_v1` tokens (tested in `packages/core/src/core.test.ts`), payload canonicalization details (`conformance/v1/vectors.json`), and Postgres RLS isolation (`pnpm test:pg`).
- Hidden in view chart: `Done`, `EngageKillSwitch`, and `ReleaseKillSwitch` transitions are omitted from the Mermaid view to keep the user-flow graph concise; TLC still checks all kill switch interleavings in full.
