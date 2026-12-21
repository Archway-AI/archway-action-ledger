---- MODULE ActionWarrantLifecycle ----
(*
 * Formal model of the Archway Action Ledger action approval and single-use warrant lifecycle.
 *
 * Faithful to:
 *   - packages/server/src/service.ts (proposeAction, decideAction, verifyWarrantPreFlight,
 *       completeAction, reconcileAction, sweepOrgTx, getActionForAgent)
 *   - packages/core/src/warrant.ts (signWarrant, verifyWarrantToken)
 *   - packages/sdk/src/client.ts (govern)
 *
 * Scope: single action with up to 2 worker execution attempts (representing concurrent
 * workers or retry after a rejected completeAction), optional kill switch toggle,
 * warrant/approval expiry sweep, and human reconciliation.
 *)
EXTENDS Naturals

CONSTANTS MAX_EFFECTS

VARIABLES
  status,         \* "none" | "pending_approval" | "approved" | "denied" | "succeeded" | "failed" | "outcome_unknown" | "reconciled" | "expired"
  warrant,        \* "none" | "open" | "consumed" | "expired"
  authority,      \* "none" | "auto" | "human_approved" | "human_declined"
  killSwitch,     \* BOOLEAN: active org/agent/action kill switch
  worker1,        \* "idle" | "verified" | "ran" | "done"
  worker2,        \* "idle" | "verified" | "ran" | "done"
  effectCount,    \* 0..MAX_EFFECTS: external side-effect invocations
  consumedCount   \* 0..2: successful Postgres al_warrants consumptions

vars == <<status, warrant, authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

TerminalStatuses == {"denied", "succeeded", "failed", "reconciled", "expired"}

Init ==
  /\ status = "none"
  /\ warrant = "none"
  /\ authority = "none"
  /\ killSwitch = FALSE
  /\ worker1 = "idle"
  /\ worker2 = "idle"
  /\ effectCount = 0
  /\ consumedCount = 0

\* --- Proposal transitions (service.ts: proposeAction) ---

ProposeAuto ==
  /\ status = "none"
  /\ ~killSwitch
  /\ status' = "approved"
  /\ warrant' = "open"
  /\ authority' = "auto"
  /\ UNCHANGED <<killSwitch, worker1, worker2, effectCount, consumedCount>>

ProposeNeedsApproval ==
  /\ status = "none"
  /\ ~killSwitch
  /\ status' = "pending_approval"
  /\ UNCHANGED <<warrant, authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

ProposeDenied ==
  /\ status = "none"
  /\ status' = "denied"
  /\ UNCHANGED <<warrant, authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

\* --- Human decision transitions (service.ts: decideAction) ---
\* Requires status = "pending_approval", matching payload_sha256, and ~killSwitch for approve.

HumanApprove ==
  /\ status = "pending_approval"
  /\ ~killSwitch
  /\ status' = "approved"
  /\ warrant' = "open"
  /\ authority' = "human_approved"
  /\ UNCHANGED <<killSwitch, worker1, worker2, effectCount, consumedCount>>

HumanDecline ==
  /\ status = "pending_approval"
  /\ status' = "denied"
  /\ authority' = "human_declined"
  /\ UNCHANGED <<warrant, killSwitch, worker1, worker2, effectCount, consumedCount>>

\* --- Kill switch transitions (service.ts: engageKillSwitch / releaseKillSwitch) ---

EngageKillSwitch ==
  /\ ~killSwitch
  /\ status \notin TerminalStatuses
  /\ killSwitch' = TRUE
  /\ UNCHANGED <<status, warrant, authority, worker1, worker2, effectCount, consumedCount>>

ReleaseKillSwitch ==
  /\ killSwitch
  /\ status \notin TerminalStatuses
  /\ killSwitch' = FALSE
  /\ UNCHANGED <<status, warrant, authority, worker1, worker2, effectCount, consumedCount>>

\* --- Expiry & sweep transitions (service.ts: sweepOrgTx) ---

SweepPendingExpired ==
  /\ status = "pending_approval"
  /\ status' = "expired"
  /\ UNCHANGED <<warrant, authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

SweepWarrantExpired ==
  /\ status = "approved"
  /\ warrant = "open"
  /\ status' = "outcome_unknown"
  /\ warrant' = "expired"
  /\ UNCHANGED <<authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

\* --- Worker pre-flight verify (service.ts: verifyWarrantPreFlight) ---
\* Faithful to code: read-only SELECT check; does NOT consume warrant or set status = "executing".

Worker1Verify ==
  /\ worker1 = "idle"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ worker1' = "verified"
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker2, effectCount, consumedCount>>

Worker2Verify ==
  /\ worker2 = "idle"
  /\ worker1 # "idle"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ worker2' = "verified"
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker1, effectCount, consumedCount>>

\* --- External provider side effect (sdk/client.ts: govern -> fn(warrant)) ---

Worker1ExecuteEffect ==
  /\ worker1 = "verified"
  /\ effectCount < MAX_EFFECTS
  /\ worker1' = "ran"
  /\ effectCount' = effectCount + 1
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker2, consumedCount>>

Worker2ExecuteEffect ==
  /\ worker2 = "verified"
  /\ effectCount < MAX_EFFECTS
  /\ worker2' = "ran"
  /\ effectCount' = effectCount + 1
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker1, consumedCount>>

\* --- Atomic warrant consumption (service.ts: completeAction) ---
\* UPDATE al_warrants SET consumed_at = now() WHERE consumed_at IS NULL AND expires_at > now()

Worker1CompleteSucceeded ==
  /\ worker1 = "ran"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ status' = "succeeded"
  /\ warrant' = "consumed"
  /\ worker1' = "done"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<authority, killSwitch, worker2, effectCount>>

Worker1CompleteFailed ==
  /\ worker1 = "ran"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ status' = "failed"
  /\ warrant' = "consumed"
  /\ worker1' = "done"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<authority, killSwitch, worker2, effectCount>>

Worker1CompleteUnknown ==
  /\ worker1 = "ran"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ status' = "outcome_unknown"
  /\ warrant' = "consumed"
  /\ worker1' = "done"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<authority, killSwitch, worker2, effectCount>>

\* Rejected completeAction (409 kill_switch_active / warrant_already_consumed / expired)
\* Leaves al_actions.status and al_warrants unchanged.
Worker1CompleteRejected ==
  /\ worker1 = "ran"
  /\ (killSwitch \/ warrant # "open" \/ status # "approved")
  /\ worker1' = "done"
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker2, effectCount, consumedCount>>

Worker2CompleteSucceeded ==
  /\ worker2 = "ran"
  /\ status = "approved"
  /\ warrant = "open"
  /\ ~killSwitch
  /\ status' = "succeeded"
  /\ warrant' = "consumed"
  /\ worker2' = "done"
  /\ consumedCount' = consumedCount + 1
  /\ UNCHANGED <<authority, killSwitch, worker1, effectCount>>

Worker2CompleteRejected ==
  /\ worker2 = "ran"
  /\ (killSwitch \/ warrant # "open" \/ status # "approved")
  /\ worker2' = "done"
  /\ UNCHANGED <<status, warrant, authority, killSwitch, worker1, effectCount, consumedCount>>

\* --- Human reconciliation (service.ts: reconcileAction) ---
\* Only permitted when status = "outcome_unknown".

HumanReconcile ==
  /\ status = "outcome_unknown"
  /\ status' = "reconciled"
  /\ UNCHANGED <<warrant, authority, killSwitch, worker1, worker2, effectCount, consumedCount>>

\* End-state stutter so valid terminal states do not trigger TLC deadlock.
Done ==
  /\ status \in TerminalStatuses
  /\ worker1 \in {"idle", "done"}
  /\ worker2 \in {"idle", "done"}
  /\ UNCHANGED vars

Next ==
  \/ ProposeAuto
  \/ ProposeNeedsApproval
  \/ ProposeDenied
  \/ HumanApprove
  \/ HumanDecline
  \/ EngageKillSwitch
  \/ ReleaseKillSwitch
  \/ SweepPendingExpired
  \/ SweepWarrantExpired
  \/ Worker1Verify
  \/ Worker2Verify
  \/ Worker1ExecuteEffect
  \/ Worker2ExecuteEffect
  \/ Worker1CompleteSucceeded
  \/ Worker1CompleteFailed
  \/ Worker1CompleteUnknown
  \/ Worker1CompleteRejected
  \/ Worker2CompleteSucceeded
  \/ Worker2CompleteRejected
  \/ HumanReconcile
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

TypeOK ==
  /\ status \in {"none", "pending_approval", "approved", "denied", "succeeded", "failed", "outcome_unknown", "reconciled", "expired"}
  /\ warrant \in {"none", "open", "consumed", "expired"}
  /\ authority \in {"none", "auto", "human_approved", "human_declined"}
  /\ killSwitch \in BOOLEAN
  /\ worker1 \in {"idle", "verified", "ran", "done"}
  /\ worker2 \in {"idle", "verified", "ran", "done"}
  /\ effectCount \in 0..MAX_EFFECTS
  /\ consumedCount \in 0..2

SingleWarrantConsumption ==
  consumedCount <= 1

NoExecutionWithoutAuthority ==
  (effectCount > 0 \/ consumedCount > 0) => authority \in {"auto", "human_approved"}

NoCompletionWhenDeniedOrExpired ==
  status \in {"denied", "expired"} => (consumedCount = 0 /\ effectCount = 0)

ReconcileOnlyAfterApproved ==
  status = "reconciled" => authority \in {"auto", "human_approved"}

NoDoubleSideEffect ==
  effectCount <= 1

====
