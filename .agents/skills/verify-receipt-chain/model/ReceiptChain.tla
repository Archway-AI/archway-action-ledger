---- MODULE ReceiptChain ----
(*
 * Formal model of the append-only, per-org SHA-256 hash-chained receipt ledger
 * under concurrent writers, batch appends, rollbacks, and tamper attempts.
 *
 * Faithful to:
 *   - packages/core/src/receipt.ts (buildReceipt, verifyReceiptChain)
 *   - packages/server/src/service.ts (acquireOrgLedgerAndSpendLockTx, appendReceiptsBatchTx,
 *       verifyOrgReceiptsTx)
 *   - packages/server/src/db/migrations/0001_init.sql (al_receipts, UNIQUE(org_id, seq),
 *       trg_al_receipts_immutable)
 *
 * Scope: 2 organizations (Org1, Org2) and 2 concurrent writers (W1 writes a 2-receipt
 * batch to Org1 such as propose+warrant; W2 writes a 1-receipt entry to Org1 or Org2).
 * Each hash is modeled injectively as <<org, seq, prevHash, tag>> (collision-free SHA-256).
 *)
EXTENDS Naturals, Sequences

VARIABLES
  lock1,         \* "none" | "W1" | "W2" (pg_advisory_xact_lock('al_receipts:org1'))
  lock2,         \* "none" | "W2" (pg_advisory_xact_lock('al_receipts:org2'))
  chain1,        \* Seq of committed receipts for Org1
  chain2,        \* Seq of committed receipts for Org2
  prevChain1,    \* Previous committed chain1 (to verify append-only monotonicity)
  w1Stage,       \* "idle" | "locked" | "read" | "done"
  w1HeadSeq,     \* Observed head seq before insert
  w1HeadHash,    \* Observed head hash before insert
  w2TargetOrg,   \* "org1" | "org2"
  w2Stage,       \* "idle" | "locked" | "read" | "done"
  w2HeadSeq,     \* Observed head seq before insert
  w2HeadHash,    \* Observed head hash before insert
  tamperBlocked  \* BOOLEAN: UPDATE/DELETE rejected by trg_al_receipts_immutable

vars == <<
  lock1, lock2, chain1, chain2, prevChain1,
  w1Stage, w1HeadSeq, w1HeadHash,
  w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash, tamperBlocked
>>

GENESIS == <<"genesis", 0, "none", "init">>

MakeHash(org, seq, prev, tag) == <<org, seq, prev, tag>>

HeadSeq(ch) == IF Len(ch) = 0 THEN 0 ELSE ch[Len(ch)].seq
HeadHash(ch) == IF Len(ch) = 0 THEN GENESIS ELSE ch[Len(ch)].hash

Init ==
  /\ lock1 = "none"
  /\ lock2 = "none"
  /\ chain1 = <<>>
  /\ chain2 = <<>>
  /\ prevChain1 = <<>>
  /\ w1Stage = "idle"
  /\ w1HeadSeq = 0
  /\ w1HeadHash = GENESIS
  /\ w2TargetOrg \in {"org1", "org2"}
  /\ w2Stage = "idle"
  /\ w2HeadSeq = 0
  /\ w2HeadHash = GENESIS
  /\ tamperBlocked = FALSE

\* --- Writer 1 (Org1, 2-receipt atomic batch: e.g. action.proposed + action.warrant_issued) ---

W1AcquireLock ==
  /\ w1Stage = "idle"
  /\ lock1 = "none"
  /\ lock1' = "W1"
  /\ w1Stage' = "locked"
  /\ UNCHANGED <<lock2, chain1, chain2, prevChain1, w1HeadSeq, w1HeadHash, w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash, tamperBlocked>>

W1ReadHead ==
  /\ w1Stage = "locked"
  /\ lock1 = "W1"
  /\ w1HeadSeq' = HeadSeq(chain1)
  /\ w1HeadHash' = HeadHash(chain1)
  /\ w1Stage' = "read"
  /\ UNCHANGED <<lock1, lock2, chain1, chain2, prevChain1, w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash, tamperBlocked>>

W1CommitBatch ==
  /\ w1Stage = "read"
  /\ lock1 = "W1"
  /\ LET s1 == w1HeadSeq + 1
         h1 == MakeHash("org1", s1, w1HeadHash, "proposed")
         r1 == [org |-> "org1", seq |-> s1, prevHash |-> w1HeadHash, hash |-> h1, tag |-> "proposed"]
         s2 == s1 + 1
         h2 == MakeHash("org1", s2, h1, "warrant_issued")
         r2 == [org |-> "org1", seq |-> s2, prevHash |-> h1, hash |-> h2, tag |-> "warrant_issued"]
     IN
     /\ prevChain1' = chain1
     /\ chain1' = chain1 \o <<r1, r2>>
     /\ lock1' = "none"
     /\ w1Stage' = "done"
  /\ UNCHANGED <<lock2, chain2, w1HeadSeq, w1HeadHash, w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash, tamperBlocked>>

W1Rollback ==
  /\ w1Stage \in {"locked", "read"}
  /\ lock1 = "W1"
  /\ lock1' = "none"
  /\ w1Stage' = "done"
  /\ UNCHANGED <<lock2, chain1, chain2, prevChain1, w1HeadSeq, w1HeadHash, w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash, tamperBlocked>>

\* --- Writer 2 (Org1 or Org2, single receipt append: e.g. feedback.recorded) ---

W2AcquireLockOrg1 ==
  /\ w2Stage = "idle"
  /\ w2TargetOrg = "org1"
  /\ lock1 = "none"
  /\ lock1' = "W2"
  /\ w2Stage' = "locked"
  /\ UNCHANGED <<lock2, chain1, chain2, prevChain1, w1Stage, w1HeadSeq, w1HeadHash, w2TargetOrg, w2HeadSeq, w2HeadHash, tamperBlocked>>

W2AcquireLockOrg2 ==
  /\ w2Stage = "idle"
  /\ w2TargetOrg = "org2"
  /\ lock2 = "none"
  /\ lock2' = "W2"
  /\ w2Stage' = "locked"
  /\ UNCHANGED <<lock1, chain1, chain2, prevChain1, w1Stage, w1HeadSeq, w1HeadHash, w2TargetOrg, w2HeadSeq, w2HeadHash, tamperBlocked>>

W2ReadHead ==
  /\ w2Stage = "locked"
  /\ LET ch == IF w2TargetOrg = "org1" THEN chain1 ELSE chain2 IN
     /\ w2HeadSeq' = HeadSeq(ch)
     /\ w2HeadHash' = HeadHash(ch)
     /\ w2Stage' = "read"
  /\ UNCHANGED <<lock1, lock2, chain1, chain2, prevChain1, w1Stage, w1HeadSeq, w1HeadHash, w2TargetOrg, tamperBlocked>>

W2CommitSingle ==
  /\ w2Stage = "read"
  /\ LET s == w2HeadSeq + 1
         h == MakeHash(w2TargetOrg, s, w2HeadHash, "feedback")
         r == [org |-> w2TargetOrg, seq |-> s, prevHash |-> w2HeadHash, hash |-> h, tag |-> "feedback"]
     IN
     IF w2TargetOrg = "org1" THEN
       /\ lock1 = "W2"
       /\ prevChain1' = chain1
       /\ chain1' = Append(chain1, r)
       /\ lock1' = "none"
       /\ UNCHANGED <<lock2, chain2>>
     ELSE
       /\ lock2 = "W2"
       /\ chain2' = Append(chain2, r)
       /\ lock2' = "none"
       /\ UNCHANGED <<lock1, chain1, prevChain1>>
  /\ w2Stage' = "done"
  /\ UNCHANGED <<w1Stage, w1HeadSeq, w1HeadHash, w2TargetOrg, w2HeadSeq, w2HeadHash, tamperBlocked>>

\* Tamper attempt (UPDATE/DELETE on al_receipts) rejected by trg_al_receipts_immutable.
TamperAttemptBlocked ==
  /\ Len(chain1) > 0
  /\ ~tamperBlocked
  /\ tamperBlocked' = TRUE
  /\ UNCHANGED <<lock1, lock2, chain1, chain2, prevChain1, w1Stage, w1HeadSeq, w1HeadHash, w2TargetOrg, w2Stage, w2HeadSeq, w2HeadHash>>

Done ==
  /\ w1Stage = "done"
  /\ w2Stage = "done"
  /\ (Len(chain1) = 0 \/ tamperBlocked)
  /\ UNCHANGED vars

Next ==
  \/ W1AcquireLock
  \/ W1ReadHead
  \/ W1CommitBatch
  \/ W1Rollback
  \/ W2AcquireLockOrg1
  \/ W2AcquireLockOrg2
  \/ W2ReadHead
  \/ W2CommitSingle
  \/ TamperAttemptBlocked
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants (matching core/receipt.ts: verifyReceiptChain) ---

ChainValid(ch, org) ==
  /\ \A i \in 1..Len(ch) :
       /\ ch[i].org = org
       /\ ch[i].seq = i
       /\ ch[i].prevHash = IF i = 1 THEN GENESIS ELSE ch[i - 1].hash
       /\ ch[i].hash = MakeHash(org, i, ch[i].prevHash, ch[i].tag)

GaplessSequences ==
  /\ \A i \in 1..Len(chain1) : chain1[i].seq = i
  /\ \A i \in 1..Len(chain2) : chain2[i].seq = i

HashChainIntact ==
  /\ ChainValid(chain1, "org1")
  /\ ChainValid(chain2, "org2")

OrgChainIsolation ==
  /\ \A i \in 1..Len(chain1) : chain1[i].org = "org1"
  /\ \A i \in 1..Len(chain2) : chain2[i].org = "org2"

AppendOnlyMonotonic ==
  /\ Len(prevChain1) <= Len(chain1)
  /\ \A i \in 1..Len(prevChain1) : chain1[i] = prevChain1[i]

====
