---- MODULE AutonomyLadder ----
(*
 * Formal model of per-(agent, action) feedback, delayed outcome rollbacks,
 * drift thresholds, and autonomy graduation / auto-demotion.
 *
 * Faithful to:
 *   - packages/core/src/schemas.ts (evaluateAutonomyTransition, summarizeAgentAutonomy)
 *   - packages/server/src/hooks-service.ts (computeAutonomyRollupTx, recordFeedback,
 *       updateActionOutcome)
 *   - packages/server/src/service.ts (updatePolicy)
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
  promotedByHuman   \* BOOLEAN: human explicitly saved policy mode = "auto" in Controls

vars == <<policyMode, observedOnly, clean, edits, penalized, timingOnly, rollbacks, promotedByHuman>>

\* Matches hooks-service.ts:139-143
CurrentRung ==
  IF policyMode = "auto" THEN "policy_autonomous_capped"
  ELSE IF observedOnly /\ policyMode # "require_approval" THEN "shadow"
  ELSE "human_approved"

TotalReviewed == clean + edits + penalized

\* Matches schemas.ts:273-315 (evaluateAutonomyTransition)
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

\* Agent runs observed hook in shadow mode (stays observedOnly until governed approval rule added).
RecordShadowClean ==
  /\ CurrentRung = "shadow"
  /\ clean < MIN_CLEAN
  /\ clean' = clean + 1
  /\ UNCHANGED <<policyMode, observedOnly, edits, penalized, timingOnly, rollbacks, promotedByHuman>>

\* Admin switches action from shadow observation to require_approval governance in Controls.
EnableHumanApprovalGate ==
  /\ policyMode = "none"
  /\ policyMode' = "require_approval"
  /\ observedOnly' = FALSE
  /\ UNCHANGED <<clean, edits, penalized, timingOnly, rollbacks, promotedByHuman>>

\* Human approves or reinforces ("Good call").
RecordCleanSignal ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ clean < MAX_CLEAN
  /\ clean' = clean + 1
  /\ UNCHANGED <<policyMode, observedOnly, edits, penalized, timingOnly, rollbacks, promotedByHuman>>

\* Human declines with reason = "timing_only" (excluded from penalized count).
RecordTimingOnlyDecline ==
  /\ CurrentRung = "human_approved"
  /\ timingOnly = 0
  /\ timingOnly' = 1
  /\ UNCHANGED <<policyMode, observedOnly, clean, edits, penalized, rollbacks, promotedByHuman>>

\* Human leaves direction ("Guide") or correction ("Needs change").
RecordDirection ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ edits = 0
  /\ edits' = 1
  /\ UNCHANGED <<policyMode, observedOnly, clean, penalized, timingOnly, rollbacks, promotedByHuman>>

RecordPenalizedCorrection ==
  /\ CurrentRung \in {"human_approved", "policy_autonomous_capped"}
  /\ penalized = 0
  /\ penalized' = 1
  /\ UNCHANGED <<policyMode, observedOnly, clean, edits, timingOnly, rollbacks, promotedByHuman>>

\* Delayed outcome arrives as reverted or negative (hooks-service.ts: updateActionOutcome).
RecordRollback ==
  /\ CurrentRung = "policy_autonomous_capped"
  /\ rollbacks = 0
  /\ rollbacks' = 1
  /\ UNCHANGED <<policyMode, observedOnly, clean, edits, penalized, timingOnly, promotedByHuman>>

\* Human explicitly promotes eligible action to capped autonomous policy in Controls.
HumanPromoteToAuto ==
  /\ VerdictReason = "eligible_for_graduation"
  /\ VerdictRequiresSignoff
  /\ policyMode' = "auto"
  /\ promotedByHuman' = TRUE
  /\ UNCHANGED <<observedOnly, clean, edits, penalized, timingOnly, rollbacks>>

\* Human manually reverts policy back to require_approval in Controls after seeing Review policy.
HumanDemoteInControls ==
  /\ policyMode = "auto"
  /\ VerdictNextRung = "auto_demoted"
  /\ policyMode' = "require_approval"
  /\ UNCHANGED <<observedOnly, clean, edits, penalized, timingOnly, rollbacks, promotedByHuman>>

Done ==
  /\ (VerdictNextRung = "auto_demoted" \/ (policyMode = "require_approval" /\ (rollbacks > 0 \/ edits > 0 \/ penalized > 0)))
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
  \/ HumanDemoteInControls
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

NoSilentAutoGraduation ==
  (policyMode = "auto") => promotedByHuman

ShadowNeverGraduatesDirectly ==
  (CurrentRung = "shadow") => (VerdictReason # "eligible_for_graduation")

RollbackTriggersDemotionVerdict ==
  (CurrentRung = "policy_autonomous_capped" /\ rollbacks > 0) =>
    (VerdictNextRung = "auto_demoted" /\ VerdictReason = "rollback_detected" /\ ~VerdictRequiresSignoff)

DriftTriggersDemotionVerdict ==
  (CurrentRung = "policy_autonomous_capped" /\ rollbacks = 0 /\ TotalReviewed >= MIN_DRIFT_TOTAL
   /\ (edits + penalized) * 100 > 15 * TotalReviewed) =>
    (VerdictNextRung = "auto_demoted" /\ VerdictReason = "drift_threshold_exceeded" /\ ~VerdictRequiresSignoff)

TimingOnlyNeverPenalizes ==
  (CurrentRung = "human_approved" /\ clean >= MIN_CLEAN /\ edits = 0 /\ penalized = 0 /\ rollbacks = 0 /\ timingOnly = 1) =>
    (VerdictReason = "eligible_for_graduation")

\* Checks whether an auto-demotion verdict (requiresHumanSignoff = FALSE) actually
\* disables policyMode = "auto" without waiting for manual Controls edits.
AutoDemotionRevokesAutoPolicy ==
  (VerdictNextRung = "auto_demoted") => (policyMode # "auto")

====
