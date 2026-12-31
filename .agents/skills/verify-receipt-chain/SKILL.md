---
name: verify-receipt-chain
description: "Formally verify the append-only, per-org SHA-256 hash-chained receipt ledger under concurrent writers, batch appends, rollbacks, and tamper attempts with TLA+ and TLC. Use whenever editing packages/core/src/receipt.ts, appendReceiptsBatchTx, acquireOrgLedgerAndSpendLockTx, verifyOrgReceiptsTx, or al_receipts triggers."
---

# Verify append-only receipt chain

Model checks concurrent multi-writer appends across two organizations, multi-receipt atomic batches, transaction rollbacks, per-org advisory lock serialization, and database immutability triggers.

## Tool choice

TLA+ with TLC checks every interleaving of two concurrent writers reading the chain head, computing linked hashes, rolling back, or committing batches across two organizations.

## Coverage and sync commit

- Sync commit: `dba4cae`
- Model files:
  - `.agents/skills/verify-receipt-chain/model/ReceiptChain.tla`
  - `.agents/skills/verify-receipt-chain/model/ReceiptChain.cfg`
  - `.agents/skills/verify-receipt-chain/model/ReceiptChain.view.mjs`
- Covered code:
  - `packages/core/src/receipt.ts`: `buildReceipt`, `computeReceiptHash`, `verifyReceiptRecord`, `verifyReceiptChain`
  - `packages/server/src/service.ts`: `acquireOrgLedgerAndSpendLockTx`, `appendReceiptsBatchTx`, `appendReceiptTx`, `verifyOrgReceiptsTx`
  - `packages/server/src/db/migrations/0001_init.sql`: `al_receipts`, `UNIQUE (org_id, seq)`, `trg_al_receipts_immutable`, `trg_al_receipts_no_truncate`

Before checking a branch, run `git diff dba4cae..HEAD -- packages/core/src/receipt.ts packages/server/src/service.ts packages/server/src/db/migrations/0001_init.sql`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `GaplessSequences`: Every organization's receipt sequence numbers run strictly `1..N` with zero gaps or duplicate numbers. A break invalidates offline `verify-receipt` verification.
- `HashChainIntact`: Every receipt's `prevHash` matches `GENESIS_PREV_HASH` at sequence 1 or the preceding receipt's `hash`, and its `hash` matches the recomputed envelope hash. A break forks or corrupts the tamper-evident log.
- `OrgChainIsolation`: Concurrent writes to Org 1 and Org 2 never mix organization IDs or cross-link hashes between tenants. A break leaks cross-tenant audit history.
- `AppendOnlyMonotonic`: Committed receipt prefixes never shrink or change. A break allows history rewriting.

## Status at `dba4cae`

All 5 checks (`GaplessSequences`, `HashChainIntact`, `OrgChainIsolation`, `AppendOnlyMonotonic`, `NoDeadlock`) hold across all 52 reachable states and 85 transitions.

## How to run

Run the TLA+ TLC model checker against `.agents/skills/verify-receipt-chain/model/ReceiptChain.tla` with its sibling `.cfg` config (keeping `.view.mjs` for optional state-graph visualization), writing generated states or charts to a folder outside this repository so build artifacts stay out of the checkout.

## Interpreting results and updating

- Every caller passing `orgLedgerLockHeld: true` to `appendReceiptsBatchTx` MUST already hold `acquireOrgLedgerAndSpendLockTx` in the same Postgres transaction. If a code change removes that lock or calls `appendReceiptsBatchTx` outside a transaction, update the model to reflect the unsynchronized read and recheck.
- Verified mutation check: removing `lock1` serialization from `W2AcquireLockOrg1` and `W2CommitSingle` immediately breaks `GaplessSequences` and `HashChainIntact` in TLC.
- Update the `.tla`, `.cfg`, and `.view.mjs` files, re-run TLC, and advance the sync commit whenever intentional receipt-chain changes land.

## Bounds and what is left out

- Bounds: 2 organizations (`org1`, `org2`), 2 concurrent writers (one 2-receipt atomic batch with optional rollback, one 1-receipt append), 52 reachable states.
- Left out: RFC 8785 JSON canonicalization byte details (covered by `conformance/v1/vectors.json`), SHA-256 cryptographic collision resistance, and Postgres `hashtext` 32-bit advisory lock hash collisions (which only over-serialize across orgs and never under-serialize within an org).
- Hidden in view chart: `Done` stutter steps only.
