---
name: verify-slack-approval-courier
description: "Formally verify the Slack Model D verdict-courier approval surface racing against Cockpit decisions, unauthorized clicks, stale replays, and expiry sweeps with TLA+ and TLC. Use whenever editing packages/server/src/slack.ts, Slack card posting or freezing in service.ts, or resolveSlackApprover."
---

# Verify Slack approval courier

Model checks concurrent races between Slack Model D interactive buttons, Cockpit approvals and declines, post-commit Slack message posting and `slack_channel` / `slack_ts` persistence, card freezing via `chat.update`, unauthorized or stale clicks, and expiry sweeps.

## Tool choice

TLA+ with TLC checks every interleaving of post-commit Slack card posting, database message-ID persistence, concurrent Slack and Cockpit verdicts, and expiry sweeps without relying on timing luck in async tests.

## Coverage and sync commit

- Sync commit: `eabd7c2`
- Model files:
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.tla`
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.cfg`
  - `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.view.mjs`
- Covered code:
  - `packages/server/src/slack.ts`: `verifySlackSignature`, `handleSlackInteraction`, `buildApprovalBlocks`, `buildFrozenBlocks`, `createSlackNotifier`
  - `packages/server/src/service.ts`: `proposeAction` (Slack post and `slack_channel`/`slack_ts` update), `decideAction` (`FOR UPDATE` lock, channel/ts check, `updateDecisionCard`), `resolveSlackApprover`, `sweepOrgTx`

Before checking a branch, run `git diff eabd7c2..HEAD -- packages/server/src/slack.ts packages/server/src/service.ts`. Advance the sync commit only after you confirm the model still matches the code at the new commit.

## Properties checked

- `AtMostOneDecision`: At most one human decision ever commits across concurrent Slack and Cockpit clicks or Slack double-clicks. A break allows conflicting verdicts or duplicate warrants.
- `DecisionMatchesStatus`: Every committed `approve` decision maps to `approved`, every `decline` maps to `denied`, and `expired` actions have zero decisions. A break leaves the database decision log inconsistent with action status.
- `NoDecisionWithoutAuth`: Unauthorized, tampered-digest, expired-timestamp, or bad-HMAC Slack clicks never record a decision. A break lets an unauthenticated Slack user approve an action.
- `NoOrphanedLiveSlackCard`: When a Slack approval card has been posted and saved for a decided action, a `chat.update` freeze must be queued so clickable buttons are not left live forever. A break leaves stale Approve/Decline buttons in Slack after Cockpit already decided the request (clicking them still fails closed with `409`).

## Status

All 6 checks (`TypeOK`, `AtMostOneDecision`, `DecisionMatchesStatus`, `NoDecisionWithoutAuth`, `NoOrphanedLiveSlackCard`, `NoDeadlock`) hold across all 50 reachable states and 106 transitions.

When `proposeAction` persists `slack_channel` and `slack_ts` via `UPDATE al_actions ... RETURNING *`, if the action was already decided while `postApprovalCard` was in flight, `proposeAction` loads the committed decision and calls `updateDecisionCard` immediately to freeze the Slack buttons.

## How to run

Run the TLA+ TLC model checker against `.agents/skills/verify-slack-approval-courier/model/SlackApprovalCourier.tla` with its sibling `.cfg` config (keeping `.view.mjs` for optional state-graph visualization), writing generated states or charts to a folder outside this repository so build artifacts stay out of the checkout.

## Interpreting results and updating

- Replay any new failure path against `createActionLedgerService` and `handleSlackInteraction` on real Postgres (`pnpm test:pg`).
- Verified mutation check: removing `status = "pending_approval"` from `SlackApprove` breaks `AtMostOneDecision` in TLC.
- Update the `.tla`, `.cfg`, and `.view.mjs` files, re-run TLC, and advance the sync commit whenever intentional Slack courier changes land.

## Bounds and what is left out

- Bounds: single pending action, concurrent Cockpit and Slack verdicts, up to 2 rejected clicks (50 reachable states, 106 transitions).
- Left out: Slack HMAC-SHA256 byte-level timing-safe comparison and 300-second window parsing (covered by `packages/server/src/slack.test.ts`), network retries on `chat.update` HTTP failures, and Slack mrkdwn escaping.
- Hidden in view chart: `Done`, `SlackUnauthorizedOrBadDigestClick`, and `SlackStaleClickAfterResolved` self-loops are omitted from the Mermaid view so the state transitions stay readable; TLC checks all of them.
