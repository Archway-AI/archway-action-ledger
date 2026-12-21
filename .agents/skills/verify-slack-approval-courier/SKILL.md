---
name: verify-slack-approval-courier
description: "Formally verify the Slack Model D verdict-courier approval surface racing against Cockpit decisions, unauthorized clicks, stale replays, and expiry sweeps with TLA+ and /statechart. Use whenever editing packages/server/src/slack.ts, Slack card posting or freezing in service.ts, or resolveSlackApprover."
---

# Verify Slack approval courier

Model checks concurrent races between Slack Model D interactive buttons, Cockpit approvals and declines, post-commit Slack message posting and `slack_channel` / `slack_ts` persistence, card freezing via `chat.update`, unauthorized or stale clicks, and expiry sweeps.

## Tool choice

TLA+ with TLC checks every interleaving of post-commit Slack card posting, database message-ID persistence, concurrent Slack and Cockpit verdicts, and expiry sweeps without relying on timing luck in async tests.

## Coverage and sync commit

- Sync commit: `dba4cae`
- Model files:
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.tla`
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.cfg`
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.view.mjs`
- Covered code:
  - `packages/server/src/slack.ts`: `verifySlackSignature`, `handleSlackInteraction`, `buildApprovalBlocks`, `buildFrozenBlocks`, `createSlackNotifier`
  - `packages/server/src/service.ts`: `proposeAction` (Slack post and `slack_channel`/`slack_ts` update), `decideAction` (`FOR UPDATE` lock, channel/ts check, `updateDecisionCard`), `resolveSlackApprover`, `sweepOrgTx`

Before checking a branch, run `git diff dba4cae..HEAD -- packages/server/src/slack.ts packages/server/src/service.ts`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `AtMostOneDecision`: At most one human decision ever commits across concurrent Slack and Cockpit clicks or Slack double-clicks. A break allows conflicting verdicts or duplicate warrants.
- `DecisionMatchesStatus`: Every committed `approve` decision maps to `approved`, every `decline` maps to `denied`, and `expired` actions have zero decisions. A break leaves the database decision log inconsistent with action status.
- `NoDecisionWithoutAuth`: Unauthorized, tampered-digest, expired-timestamp, or bad-HMAC Slack clicks never record a decision. A break lets an unauthenticated Slack user approve an action.
- `NoOrphanedLiveSlackCard`: When a Slack approval card has been posted and saved for a decided action, a `chat.update` freeze must be queued so clickable buttons are not left live forever. A break leaves stale Approve/Decline buttons in Slack after Cockpit already decided the request (clicking them still fails closed with `409`).

## Known finding at `dba4cae`

`NoOrphanedLiveSlackCard` currently fails (confirmed by replaying the counterexample against `createActionLedgerService` and Postgres):

1. `proposeAction` commits `status = "pending_approval"` with `slack_channel = NULL` and starts async `slack.postApprovalCard`.
2. Human approves the request in Cockpit before `proposeAction` persists `slack_channel` and `slack_ts`. `decideAction` sees `row.slack_channel === NULL` and skips `slack.updateDecisionCard`.
3. `slack.postApprovalCard` completes and `proposeAction` saves `slack_channel` and `slack_ts` in a follow-up transaction.
4. Result: `al_actions.status = "approved"`, `al_actions.slack_ts` is populated, and the Slack card remains live with clickable buttons forever (`slackCardsFrozen = 0`). Clicking the stale buttons returns `409 action_already_decided`, so `AtMostOneDecision` still holds.

Do not weaken `NoOrphanedLiveSlackCard` to hide this finding. If a code change re-checks `al_actions.status` when saving `slack_channel`/`slack_ts` and freezes immediately if already decided, update `SaveSlackCardRef` in the model to match and recheck.

## How to run

Run the pstack `/statechart` skill against `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.tla` with its sibling `.cfg` config and `.view.mjs` view, writing output to a new folder outside this repository so generated charts stay out of the checkout.

## Interpreting results and updating

- Replay any new failure path against `createActionLedgerService` and `handleSlackInteraction` on real Postgres (`pnpm test:pg`).
- Verified mutation check: removing `status = "pending_approval"` from `SlackApprove` breaks `AtMostOneDecision` in TLC.
- Use `/maintain-formal-verification-skill` when updating this model after intentional Slack courier changes.

## Bounds and what is left out

- Bounds: single pending action, concurrent Cockpit and Slack verdicts, up to 2 rejected clicks (62 reachable states, 130 transitions).
- Left out: Slack HMAC-SHA256 byte-level timing-safe comparison and 300-second window parsing (covered by `packages/server/src/slack.test.ts`), network retries on `chat.update` HTTP failures, and Slack mrkdwn escaping.
- Hidden in view chart: `Done`, `SlackUnauthorizedOrBadDigestClick`, and `SlackStaleClickAfterResolved` self-loops are omitted from the Mermaid view so the state transitions stay readable; TLC checks all of them.
