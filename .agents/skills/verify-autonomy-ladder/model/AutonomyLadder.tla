---- MODULE AutonomyLadder ----
(*
 * Formal model of per-(agent, action) feedback, delayed outcome rollbacks,
 * drift thresholds, and enforced autonomy graduation / auto-demotion.
 *
 * Faithful to:
 *   - packages/core/src/schemas.ts (evaluateAutonomyTransition, summarizeAgentAutonomy)
 *   - packages/server/src/hooks-service.ts (enforceAutoDemotionTx, computeAutonomyRollupTx,
 *       recordFeedback, updateActionOutcome, recordAction)
 *   - packages/server/src/service.ts (updatePolicy, decideAction)
 *   - apps/cockpit/src/app/brief/page.tsx (read-only Brief, promotion only via Controls)
 *
 * Scaled thresholds (preserving exact transition predicates):
 *   MIN_CLEAN = 2 (production default: 10)
 *   MIN_DRIFT_TOTAL = 3 (production default: 5; exact > 15% drift ratio preserved)
 *)
EXTENDS Naturals

CONSTANTS MIN_CLEAN, MIN_DRIFT_TOTAL, MAX_CLEAN

VARIABLES
  policyMode,       \* "none" | "require_approval" | "auto" (al_policies active rule)
  observedOnly,     \* BOOLEAN: BOOL_AND(attestation = 'agent_reported')
  clean,            \* 0..MAX_CLEAN: clean approvals + reinforcements
  edits,            \* 0..1: directions
  penalized,        \* 0..1: penalized declines + corrections (excluding timing_only)
  timingOnly,       \* 0..1: timing_only declines (never penalize)
  rollbacks,        \* 0..1: reverted or negative outcomes
  promotedByHuman,  \* BOOLEAN: human explicitly saved policy mode = "auto" in Controls
  systemDemoted     \* BOOLEAN: enforceAutoDemotionTx downgraded auto policy on rollback or drift

vars == <<
  policyMode, observedOnly, clean, edits, penalized,
  timingOnly, rollbacks, promotedByHuman, systemDemoted
>>

CurrentRung ==
  IF policyMode = "auto" THEN "policy_autonomous_capped"
  ELSE IF observedOnly /\ policyMode # "require_approval" THEN "shadow"
  ELSE "human_approved"

TotalReviewed == clean + edits + penalized

WouldAutoDemote(pm, c, e, p, r) ==
  /\ pm = "auto"
  /\ (r > 0 \/ ((c + e + p) >= MIN_DRIFT_TOTAL /\ (e + p) * 100 > 15 * (c + e + p)))

VerdictNextRung ==
  IF CurrentRung = "policy_autonomous_capped" THEN
    IF rollbacks > 0 THEN "auto_demoted"
    ELSE IF TotalReviewed >= MIN_DRIFT_TOTAL /\ (edits + penalized) * 100 > 15 * TotalReviewed
      THEN "auto_demoted"
    ELSE "policy_autonomous_capped"
  ELSE IF CurrentRung = "human_approved"
       /\ clean >= MIN_CLEAN /\ edits = 0 /\ penalized = 0 /\ rollbacks = 0
    THEN "policy_autonomous_capped"
  ELSE CurrentRung

VerdictRequiresSignoff ==
  CurrentRung = "human_approved"
    /\ clean >= MIN_CLEAN /\ edits = 0 /\ penalized = 0 /\ rollbacks = 0

VerdictReason ==
  IF CurrentRung = "policy_autonomous_capped" THEN
    IF rollbacks > 0 THEN "rollback_detected"
    ELSE IF TotalReviewed >= MIN_DRIFT_TOTAL /\ (edits + penalized) * 100 > 15 * TotalReviewed
      THEN "drift_threshold_exceeded"
    ELSE "stay"
  ELSE IF VerdictRequiresSignoff THEN "eligible_for_graduation"
  ELSE "stay"

Init ==
  /\ policyMode = "none"
  /\ observedOnly = TRUE
  /\ clean = 0
  /\ edits = 0
  /\ penalized = 0
  /\ timingOnly = 0
  /\ rollbacks = 0
  /\ promotedByHuman = FALSE
  /\ systemDemoted = FALSE

RecordShadowClean ==
  /\ CurrentRung = "shadow"
  /\ clean < MIN_CLEAN
  /\ clean' = clean + 1
  /\ UNCHANGED <<policyMode, observedOnly, edits, penalized, timingOnly, rollbacks, promotedByHuman, systemDemoted>>

EnableHumanApprovalGate ==
  /\ policyMode = "none"
  /\ policyMode' = "require_approval"
  /\ observedOnly' = FALSE
  /\ UNCHANGED <<clean, edits, penalized, timingOnly, rollbacks, promotedByHuman, systemDemoted>>

RecordCleanSignal ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ clean < MAX_CLEAN
  /\ clean' = clean + 1
  /\ UNCHANGED <<policyMode, observedOnly, edits, penalized, timingOnly, rollbacks, promotedByHuman, systemDemoted>>

RecordTimingOnlyDecline ==
  /\ CurrentRung = "human_approved"
  /\ timingOnly = 0
  /\ timingOnly' = 1
  /\ UNCHANGED <<policyMode, observedOnly, clean, edits, penalized, rollbacks, promotedByHuman, systemDemoted>>

\* Human leaves direction ("Guide"). If action is auto and drift exceeds 15%,
\* enforceAutoDemotionTx atomically reverts policyMode to "require_approval".
RecordDirection ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ edits = 0
  /\ LET demote == WouldAutoDemote(policyMode, clean, 1, penalized, rollbacks) IN
     /\ edits' = 1
     /\ policyMode' = IF demote THEN "require_approval" ELSE policyMode
     /\ systemDemoted' = IF demote THEN TRUE ELSE systemDemoted
  /\ UNCHANGED <<observedOnly, clean, penalized, timingOnly, rollbacks, promotedByHuman>>

\* Human flags issue ("Needs change"). Atomically demotes auto policy on >15% drift.
RecordPenalizedCorrection ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ penalized = 0
  /\ LET demote == WouldAutoDemote(policyMode, clean, edits, 1, rollbacks) IN
     /\ penalized' = 1
     /\ policyMode' = IF demote THEN "require_approval" ELSE policyMode
     /\ systemDemoted' = IF demote THEN TRUE ELSE systemDemoted
  /\ UNCHANGED <<observedOnly, clean, edits, timingOnly, rollbacks, promotedByHuman>>

\* Delayed outcome reports rollback (reverted/negative). enforceAutoDemotionTx
\* atomically downgrades auto policy to "require_approval" inside the same transaction.
RecordRollback ==
  /\ CurrentRung = "policy_autonomous_capped"
  /\ rollbacks = 0
  /\ rollbacks' = 1
  /\ policyMode' = "require_approval"
  /\ systemDemoted' = TRUE
  /\ UNCHANGED <<observedOnly, clean, edits, penalized, timingOnly, promotedByHuman>>

\* Human explicitly promotes eligible action to capped autonomous policy in Controls.
HumanPromoteToAuto ==
  /\ VerdictReason = "eligible_for_graduation"
  /\ VerdictRequiresSignoff
  /\ policyMode' = "auto"
  /\ promotedByHuman' = TRUE
  /\ UNCHANGED <<observedOnly, clean, edits, penalized, timingOnly, rollbacks, systemDemoted>>

Done ==
  /\ policyMode = "require_approval"
  /\ (rollbacks > 0 \/ edits > 0 \/ penalized > 0)
  /\ UNCHANGED vars

Next ==
  \/ RecordShadowClean
  \/ EnableHumanApprovalGate
  \/ RecordCleanSignal
  \/ RecordTimingOnlyDecline
  \/ RecordDirection
  \/ RecordPenalizedCorrection
  \/ RecordRollback
  \/ HumanPromoteToAuto
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

NoSilentAutoGraduation ==
  (policyMode = "auto") => promotedByHuman

ShadowNeverGraduatesDirectly ==
  (CurrentRung = "shadow") => (VerdictReason # "eligible_for_graduation")

TimingOnlyNeverPenalizes ==
  (CurrentRung = "human_approved" /\ clean >= MIN_CLEAN /\ edits = 0 /\ penalized = 0 /\ rollbacks = 0 /\ timingOnly = 1) =>
    (VerdictReason = "eligible_for_graduation")

AutoDemotionRevokesAutoPolicy ==
  (VerdictNextRung = "auto_demoted") => (policyMode # "auto")

RollbackOrDriftNeverStaysAuto ==
  (promotedByHuman /\ (rollbacks > 0 \/ (TotalReviewed >= MIN_DRIFT_TOTAL /\ (edits + penalized) * 100 > 15 * TotalReviewed))) =>
    (policyMode = "require_approval" /\ systemDemoted)

====
