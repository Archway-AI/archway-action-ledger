---
name: verify-policy-spend-caps
description: "Formally verify Action Ledger policy evaluation, per-action and daily auto-spend caps, idempotency locking, kill-switch overrides, and hook violation tagging with TLA+ and TLC. Use whenever editing evaluatePolicy, spend cap queries, advisory locks in proposeAction or recordAction, or idempotency handling."
---

# Verify policy evaluation and spend caps

Model checks concurrent money-moving proposals racing against per-action caps, UTC daily auto-spend caps, kill-switch overrides, critical-risk floors, and shared `Idempotency-Key` replay or conflict handling.

## Tool choice

TLA+ with TLC exhaustively checks all lock interleavings between two concurrent proposals (`A` and `B`), shared or distinct idempotency keys, cap configuration states, critical-risk tiers, and active kill switches.

## Coverage and sync commit

- Sync commit: `dba4cae`
- Model files:
  - `.agents/skills/verify-policy-spend-caps/model/PolicySpendCaps.tla`
  - `.agents/skills/verify-policy-spend-caps/model/PolicySpendCaps.cfg`
  - `.agents/skills/verify-policy-spend-caps/model/PolicySpendCaps.view.mjs`
- Covered code:
  - `packages/core/src/policy.ts`: `evaluatePolicy`, `findBlockingSwitch`, `matchActionPattern`
  - `packages/server/src/service.ts`: `acquireIdempotencyLockTx`, `acquireOrgLedgerAndSpendLockTx`, `loadEvalContextTx`, `proposeAction`
  - `packages/server/src/hooks-service.ts`: `recordAction`

Before checking a branch, run `git diff dba4cae..HEAD -- packages/core/src/policy.ts packages/server/src/service.ts packages/server/src/hooks-service.ts`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `DailySpendWithinCap`: Total `policy_auto_allowed` spend in a UTC day never exceeds `dailyCapCents`, even under concurrent proposals. A break lets parallel agents drain past the org daily auto-spend limit.
- `CriticalNeverAuto`: Critical-risk actions never receive `auto` approval. A break allows high-blast-radius actions to run without human sign-off.
- `KillSwitchAlwaysDenies`: An active kill switch blocks every new proposal (`deny`), never returning `auto` or `require_approval`, and `recordAction` under an active switch logs a policy violation. A break lets actions bypass an emergency stop.
- `UncappedMoneyNeverAuto`: Positive-amount actions without both `maxAmountCents` and `dailyCapCents` never auto-execute. A break allows unbounded financial auto-execution.
- `IdempotencyNoDoubleCharge`: Replaying a shared `Idempotency-Key` with the same payload returns `replayed` without charging `dailyAutoSpend` twice, and reusing it with a different payload returns `conflict`. A break double-counts spend or executes mismatched payloads silently.

## Status at `dba4cae`

All 7 checks (`TypeOK`, `DailySpendWithinCap`, `CriticalNeverAuto`, `KillSwitchAlwaysDenies`, `UncappedMoneyNeverAuto`, `IdempotencyNoDoubleCharge`, `NoDeadlock`) hold across all 410 reachable states and 506 transitions.

## How to run

Run the TLA+ TLC model checker against `.agents/skills/verify-policy-spend-caps/model/PolicySpendCaps.tla` with its sibling `.cfg` config (keeping `.view.mjs` for optional state-graph visualization), writing generated states or charts to a folder outside this repository so build artifacts stay out of the checkout.

## Interpreting results and updating

- If any invariant breaks, inspect the shortest path reported by TLC and replay the exact sequence against `evaluatePolicy` or concurrent `proposeAction` calls on Postgres (`pnpm test:pg`).
- Verify that lock acquisition order stays `acquireIdempotencyLockTx` before `acquireOrgLedgerAndSpendLockTx` in both `proposeAction` and `recordAction` so no AB-BA lock deadlock is introduced.
- Verified mutation check: removing `spendLockOwner` serialization from `ReqBAcquireLocks` and `ReqBEvaluateAndCommit` immediately breaks `DailySpendWithinCap` in TLC (`dailyAutoSpend = 4 > 3`).
- Update the `.tla`, `.cfg`, and `.view.mjs` files, re-run TLC, and advance the sync commit whenever intentional policy or spend-cap changes land.

## Bounds and what is left out

- Bounds: 2 concurrent proposals of 2 units each, `MAX_ACTION_CAP = 2`, `DAILY_CAP = 3` (scaled from dollar cents while preserving the `2 <= 2` and `2 + 2 > 3` boundary), 410 reachable states.
- Left out: wildcard pattern scoring edge cases (`matchActionPattern` unit-tested in `packages/core/src/core.test.ts`), negative/NaN input validation, and UTC midnight rollover SQL (`date_trunc('day', ...)`).
- Hidden in view chart: `Done` stutter steps only.
