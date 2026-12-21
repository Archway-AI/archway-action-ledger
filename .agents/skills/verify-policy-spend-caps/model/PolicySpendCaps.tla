---- MODULE PolicySpendCaps ----
(*
 * Formal model of policy evaluation, daily auto-spend caps, idempotency locks,
 * kill-switch overrides, and hook bypass detection.
 *
 * Faithful to:
 *   - packages/core/src/policy.ts (evaluatePolicy, findBlockingSwitch, matchActionPattern)
 *   - packages/server/src/service.ts (acquireIdempotencyLockTx, acquireOrgLedgerAndSpendLockTx,
 *       loadEvalContextTx, proposeAction)
 *   - packages/server/src/hooks-service.ts (recordAction)
 *
 * Scope: 2 concurrent proposals (A and B) with configurable risk, cap coverage, amount,
 * shared idempotency key (same or conflicting payload), org kill switch, and Postgres
 * advisory lock serialization (al_idem acquired strictly before al_receipts).
 * Scaled spend units: 1 unit = $25 (MAX_ACTION_CAP = 2 -> $50, DAILY_CAP = 3 -> $75).
 *)
EXTENDS Naturals

CONSTANTS MAX_ACTION_CAP, DAILY_CAP

VARIABLES
  killSwitch,      \* BOOLEAN: active org kill switch
  capsConfigured,  \* BOOLEAN: policy auto rule defines both maxAmountCents and dailyCapCents
  spendLockOwner,  \* "none" | "A" | "B" (pg_advisory_xact_lock('al_receipts:' || orgId))
  idemLockOwner,   \* "none" | "A" | "B" (pg_advisory_xact_lock('al_idem:' || orgId || ':' || key))
  dailyAutoSpend,  \* 0..6: sum of committed policy_auto_allowed amounts today
  idemKeyDigest,   \* "none" | "pA" | "pB" (stored idempotency_digest for shared key)
  reqAStage,       \* "idle" | "locked" | "done"
  reqBStage,       \* "idle" | "locked" | "done"
  reqAResult,      \* "none" | "auto" | "require_approval" | "deny" | "replayed" | "conflict"
  reqBResult,      \* "none" | "auto" | "require_approval" | "deny" | "replayed" | "conflict"
  reqARisk,        \* "standard" | "critical"
  reqBSharedKey,   \* BOOLEAN: whether A and B share an Idempotency-Key
  reqBPayloadSame, \* BOOLEAN: whether B's payload digest matches A's
  hookViolated     \* BOOLEAN: recordAction flagged policy_violation under active kill switch

vars == <<
  killSwitch, capsConfigured, spendLockOwner, idemLockOwner, dailyAutoSpend,
  idemKeyDigest, reqAStage, reqBStage, reqAResult, reqBResult,
  reqARisk, reqBSharedKey, reqBPayloadSame, hookViolated
>>

Init ==
  /\ killSwitch \in {FALSE, TRUE}
  /\ capsConfigured \in {FALSE, TRUE}
  /\ spendLockOwner = "none"
  /\ idemLockOwner = "none"
  /\ dailyAutoSpend = 0
  /\ idemKeyDigest = "none"
  /\ reqAStage = "idle"
  /\ reqBStage = "idle"
  /\ reqAResult = "none"
  /\ reqBResult = "none"
  /\ reqARisk \in {"standard", "critical"}
  /\ reqBSharedKey \in {FALSE, TRUE}
  /\ reqBPayloadSame \in {FALSE, TRUE}
  /\ hookViolated = FALSE

AmountA == 2
AmountB == 2

DigestA == "pA"
DigestB == IF reqBPayloadSame THEN "pA" ELSE "pB"

EvalDecision(risk, amount, spend, sw, hasCaps) ==
  IF sw THEN "deny"
  ELSE IF risk = "critical" THEN "require_approval"
  ELSE IF ~hasCaps THEN "require_approval"
  ELSE IF amount > MAX_ACTION_CAP THEN "require_approval"
  ELSE IF spend + amount > DAILY_CAP THEN "require_approval"
  ELSE "auto"

\* Both A and B acquire al_idem before al_receipts when using the shared key (service.ts:716,771).
ReqAAcquireLocks ==
  /\ reqAStage = "idle"
  /\ (~reqBSharedKey \/ idemLockOwner = "none")
  /\ spendLockOwner = "none"
  /\ idemLockOwner' = IF reqBSharedKey THEN "A" ELSE idemLockOwner
  /\ spendLockOwner' = "A"
  /\ reqAStage' = "locked"
  /\ UNCHANGED <<
      killSwitch, capsConfigured, dailyAutoSpend, idemKeyDigest,
      reqBStage, reqAResult, reqBResult, reqARisk, reqBSharedKey, reqBPayloadSame, hookViolated
     >>

ReqAEvaluateAndCommit ==
  /\ reqAStage = "locked"
  /\ spendLockOwner = "A"
  /\ IF reqBSharedKey /\ idemKeyDigest # "none" THEN
       IF idemKeyDigest = DigestA THEN
         /\ reqAResult' = "replayed"
         /\ dailyAutoSpend' = dailyAutoSpend
         /\ idemKeyDigest' = idemKeyDigest
       ELSE
         /\ reqAResult' = "conflict"
         /\ dailyAutoSpend' = dailyAutoSpend
         /\ idemKeyDigest' = idemKeyDigest
     ELSE
       LET d == EvalDecision(reqARisk, AmountA, dailyAutoSpend, killSwitch, capsConfigured) IN
       /\ reqAResult' = d
       /\ dailyAutoSpend' = IF d = "auto" THEN dailyAutoSpend + AmountA ELSE dailyAutoSpend
       /\ idemKeyDigest' = IF reqBSharedKey THEN DigestA ELSE idemKeyDigest
  /\ spendLockOwner' = "none"
  /\ idemLockOwner' = IF idemLockOwner = "A" THEN "none" ELSE idemLockOwner
  /\ reqAStage' = "done"
  /\ UNCHANGED <<
      killSwitch, capsConfigured, reqBStage, reqBResult, reqARisk,
      reqBSharedKey, reqBPayloadSame, hookViolated
     >>

ReqBAcquireLocks ==
  /\ reqBStage = "idle"
  /\ (~reqBSharedKey \/ idemLockOwner = "none")
  /\ spendLockOwner = "none"
  /\ idemLockOwner' = IF reqBSharedKey THEN "B" ELSE idemLockOwner
  /\ spendLockOwner' = "B"
  /\ reqBStage' = "locked"
  /\ UNCHANGED <<
      killSwitch, capsConfigured, dailyAutoSpend, idemKeyDigest,
      reqAStage, reqAResult, reqBResult, reqARisk, reqBSharedKey, reqBPayloadSame, hookViolated
     >>

ReqBEvaluateAndCommit ==
  /\ reqBStage = "locked"
  /\ spendLockOwner = "B"
  /\ IF reqBSharedKey /\ idemKeyDigest # "none" THEN
       IF idemKeyDigest = DigestB THEN
         /\ reqBResult' = "replayed"
         /\ dailyAutoSpend' = dailyAutoSpend
         /\ idemKeyDigest' = idemKeyDigest
       ELSE
         /\ reqBResult' = "conflict"
         /\ dailyAutoSpend' = dailyAutoSpend
         /\ idemKeyDigest' = idemKeyDigest
     ELSE
       LET riskB == IF reqBSharedKey /\ reqBPayloadSame THEN reqARisk ELSE "standard"
           d == EvalDecision(riskB, AmountB, dailyAutoSpend, killSwitch, capsConfigured) IN
       /\ reqBResult' = d
       /\ dailyAutoSpend' = IF d = "auto" THEN dailyAutoSpend + AmountB ELSE dailyAutoSpend
       /\ idemKeyDigest' = IF reqBSharedKey THEN DigestB ELSE idemKeyDigest
  /\ spendLockOwner' = "none"
  /\ idemLockOwner' = IF idemLockOwner = "B" THEN "none" ELSE idemLockOwner
  /\ reqBStage' = "done"
  /\ UNCHANGED <<
      killSwitch, capsConfigured, reqAStage, reqAResult, reqARisk,
      reqBSharedKey, reqBPayloadSame, hookViolated
     >>

HookRecordUnderKillSwitch ==
  /\ killSwitch
  /\ ~hookViolated
  /\ spendLockOwner = "none"
  /\ hookViolated' = TRUE
  /\ UNCHANGED <<
      killSwitch, capsConfigured, spendLockOwner, idemLockOwner, dailyAutoSpend,
      idemKeyDigest, reqAStage, reqBStage, reqAResult, reqBResult,
      reqARisk, reqBSharedKey, reqBPayloadSame
     >>

Done ==
  /\ reqAStage = "done"
  /\ reqBStage = "done"
  /\ (~killSwitch \/ hookViolated)
  /\ UNCHANGED vars

Next ==
  \/ ReqAAcquireLocks
  \/ ReqAEvaluateAndCommit
  \/ ReqBAcquireLocks
  \/ ReqBEvaluateAndCommit
  \/ HookRecordUnderKillSwitch
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

TypeOK ==
  /\ killSwitch \in BOOLEAN
  /\ capsConfigured \in BOOLEAN
  /\ spendLockOwner \in {"none", "A", "B"}
  /\ idemLockOwner \in {"none", "A", "B"}
  /\ dailyAutoSpend \in 0..6
  /\ reqAStage \in {"idle", "locked", "done"}
  /\ reqBStage \in {"idle", "locked", "done"}
  /\ reqAResult \in {"none", "auto", "require_approval", "deny", "replayed", "conflict"}
  /\ reqBResult \in {"none", "auto", "require_approval", "deny", "replayed", "conflict"}

DailySpendWithinCap ==
  dailyAutoSpend <= DAILY_CAP

CriticalNeverAuto ==
  (reqARisk = "critical") => (reqAResult # "auto")

KillSwitchAlwaysDenies ==
  killSwitch => (reqAResult \in {"none", "deny", "replayed", "conflict"}
                 /\ reqBResult \in {"none", "deny", "replayed", "conflict"})

UncappedMoneyNeverAuto ==
  (~capsConfigured) => (reqAResult # "auto" /\ reqBResult # "auto")

IdempotencyNoDoubleCharge ==
  (reqBSharedKey /\ reqAStage = "done" /\ reqBStage = "done") =>
    /\ (reqAResult \in {"replayed", "conflict"} \/ reqBResult \in {"replayed", "conflict"})
    /\ (reqBPayloadSame => (reqAResult = "replayed" \/ reqBResult = "replayed"))
    /\ (~reqBPayloadSame => (reqAResult = "conflict" \/ reqBResult = "conflict"))
    /\ dailyAutoSpend <= AmountA

====
