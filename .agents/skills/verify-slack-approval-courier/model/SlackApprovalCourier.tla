---- MODULE SlackApprovalCourier ----
(*
 * Formal model of Slack Model D verdict-courier approval surface racing against
 * Cockpit approvals, unauthorized clicks, stale replays, and expiry sweeps.
 *
 * Faithful to:
 *   - packages/server/src/slack.ts (verifySlackSignature, handleSlackInteraction,
 *       buildApprovalBlocks, buildFrozenBlocks)
 *   - packages/server/src/service.ts (proposeAction Slack post + post-commit slack_channel/ts
 *       UPDATE, decideAction FOR UPDATE + updateDecisionCard, resolveSlackApprover, sweepOrgTx)
 *)
EXTENDS Naturals

VARIABLES
  status,            \* "pending_approval" | "approved" | "denied" | "expired"
  slackCard,         \* "unposted" | "live" | "frozen"
  slackRefSaved,     \* BOOLEAN: post-commit UPDATE al_actions SET slack_channel, slack_ts completed
  slackUpdatePending,\* BOOLEAN: decideAction saw non-null slack_channel/ts and queued chat.update
  decisionCount,     \* 0..2: rows inserted into al_decisions (UNIQUE(org_id, action_id))
  verdict,           \* "none" | "approve" | "decline"
  decidedBy,         \* "none" | "cockpit" | "slack"
  rejectedClicks     \* 0..2: unauthorized/stale/duplicate Slack clicks refused (401/403/409)

vars == <<
  status, slackCard, slackRefSaved, slackUpdatePending,
  decisionCount, verdict, decidedBy, rejectedClicks
>>

Init ==
  /\ status = "pending_approval"
  /\ slackCard = "unposted"
  /\ slackRefSaved = FALSE
  /\ slackUpdatePending = FALSE
  /\ decisionCount = 0
  /\ verdict = "none"
  /\ decidedBy = "none"
  /\ rejectedClicks = 0

\* 1. proposeAction post-commit calls slack.postApprovalCard (service.ts:890).
SlackPostCard ==
  /\ slackCard = "unposted"
  /\ slackCard' = "live"
  /\ UNCHANGED <<status, slackRefSaved, slackUpdatePending, decisionCount, verdict, decidedBy, rejectedClicks>>

\* 2. proposeAction runs a separate tx to persist slack_channel & slack_ts (service.ts).
\* Checks RETURNING status: if already decided while postApprovalCard was in flight,
\* queues chat.update immediately so no live Slack card is ever orphaned.
SaveSlackCardRef ==
  /\ slackCard = "live"
  /\ ~slackRefSaved
  /\ slackRefSaved' = TRUE
  /\ slackUpdatePending' = IF status \in {"approved", "denied"} THEN TRUE ELSE slackUpdatePending
  /\ UNCHANGED <<status, slackCard, decisionCount, verdict, decidedBy, rejectedClicks>>

\* 3. Human decides in Cockpit (service.ts: decideAction channel = "cockpit").
\* Queues chat.update ONLY if row.slack_channel and row.slack_ts were already saved.
CockpitApprove ==
  /\ status = "pending_approval"
  /\ status' = "approved"
  /\ decisionCount' = decisionCount + 1
  /\ verdict' = "approve"
  /\ decidedBy' = "cockpit"
  /\ slackUpdatePending' = slackRefSaved
  /\ UNCHANGED <<slackCard, slackRefSaved, rejectedClicks>>

CockpitDecline ==
  /\ status = "pending_approval"
  /\ status' = "denied"
  /\ decisionCount' = decisionCount + 1
  /\ verdict' = "decline"
  /\ decidedBy' = "cockpit"
  /\ slackUpdatePending' = slackRefSaved
  /\ UNCHANGED <<slackCard, slackRefSaved, rejectedClicks>>

\* 4. Authorized, HMAC-valid, in-window Slack approver clicks Approve/Decline while card is live.
SlackApprove ==
  /\ slackCard = "live"
  /\ status = "pending_approval"
  /\ status' = "approved"
  /\ decisionCount' = decisionCount + 1
  /\ verdict' = "approve"
  /\ decidedBy' = "slack"
  /\ slackUpdatePending' = slackRefSaved
  /\ UNCHANGED <<slackCard, slackRefSaved, rejectedClicks>>

SlackDecline ==
  /\ slackCard = "live"
  /\ status = "pending_approval"
  /\ status' = "denied"
  /\ decisionCount' = decisionCount + 1
  /\ verdict' = "decline"
  /\ decidedBy' = "slack"
  /\ slackUpdatePending' = slackRefSaved
  /\ UNCHANGED <<slackCard, slackRefSaved, rejectedClicks>>

\* 5. Unauthorized click (bad HMAC / replay >300s / unmapped user / wrong digest) -> 401/403/409.
SlackUnauthorizedOrBadDigestClick ==
  /\ slackCard = "live"
  /\ rejectedClicks < 1
  /\ rejectedClicks' = rejectedClicks + 1
  /\ UNCHANGED <<status, slackCard, slackRefSaved, slackUpdatePending, decisionCount, verdict, decidedBy>>

\* 6. Stale or duplicate click on live card after already decided or expired -> 409 action_already_decided.
SlackStaleClickAfterResolved ==
  /\ slackCard = "live"
  /\ status # "pending_approval"
  /\ rejectedClicks < 2
  /\ rejectedClicks' = rejectedClicks + 1
  /\ UNCHANGED <<status, slackCard, slackRefSaved, slackUpdatePending, decisionCount, verdict, decidedBy>>

\* 7. Post-commit chat.update freezes buttons in Slack (service.ts:1229).
SlackFreezeCard ==
  /\ slackUpdatePending
  /\ slackCard = "live"
  /\ slackCard' = "frozen"
  /\ slackUpdatePending' = FALSE
  /\ UNCHANGED <<status, slackRefSaved, decisionCount, verdict, decidedBy, rejectedClicks>>

\* 8. Expiry sweep expires pending action (service.ts: sweepOrgTx).
SweepExpired ==
  /\ status = "pending_approval"
  /\ status' = "expired"
  /\ UNCHANGED <<slackCard, slackRefSaved, slackUpdatePending, decisionCount, verdict, decidedBy, rejectedClicks>>

Done ==
  /\ status # "pending_approval"
  /\ ~slackUpdatePending
  /\ (slackCard = "unposted" \/ slackRefSaved)
  /\ UNCHANGED vars

Next ==
  \/ SlackPostCard
  \/ SaveSlackCardRef
  \/ CockpitApprove
  \/ CockpitDecline
  \/ SlackApprove
  \/ SlackDecline
  \/ SlackUnauthorizedOrBadDigestClick
  \/ SlackStaleClickAfterResolved
  \/ SlackFreezeCard
  \/ SweepExpired
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

TypeOK ==
  /\ status \in {"pending_approval", "approved", "denied", "expired"}
  /\ slackCard \in {"unposted", "live", "frozen"}
  /\ slackRefSaved \in BOOLEAN
  /\ slackUpdatePending \in BOOLEAN
  /\ decisionCount \in 0..2
  /\ verdict \in {"none", "approve", "decline"}
  /\ decidedBy \in {"none", "cockpit", "slack"}
  /\ rejectedClicks \in 0..2

AtMostOneDecision ==
  decisionCount <= 1

DecisionMatchesStatus ==
  /\ (verdict = "approve" => status = "approved")
  /\ (verdict = "decline" => status = "denied")
  /\ (status = "expired" => decisionCount = 0)

NoDecisionWithoutAuth ==
  (decisionCount > 0) => decidedBy \in {"cockpit", "slack"}

\* Checks whether an action decided after a Slack card was posted can ever finish
\* with the Slack card permanently unfrozen (no pending chat.update).
NoOrphanedLiveSlackCard ==
  (status \in {"approved", "denied"} /\ slackCard = "live" /\ slackRefSaved) => slackUpdatePending

====
