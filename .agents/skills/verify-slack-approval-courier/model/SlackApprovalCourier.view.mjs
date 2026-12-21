export const title = "Slack and Cockpit dual-surface approval flow";

export const colors = {
  pending: "yellow",
  deciding: "teal",
  frozen: "purple",
  expired: "tan",
};

export function state(v) {
  if (v.status === "pending_approval") {
    if (v.slackCard === "unposted") return "Waiting in Cockpit (Slack posting)";
    return v.slackRefSaved ? "Live in Cockpit and Slack" : "Live in Slack (ref unsaved)";
  }
  if (v.status === "expired") {
    return v.slackCard === "live" ? "Expired (Slack card still live)" : "Expired";
  }
  const label = v.verdict === "approve" ? "Approved" : "Declined";
  if (v.slackCard === "frozen") return `${label} (Slack frozen)`;
  if (v.slackCard === "live") {
    if (v.slackUpdatePending) return `${label} (freezing Slack)`;
    return v.slackRefSaved ? `${label} (Slack card orphaned live)` : `${label} (Slack ref unsaved)`;
  }
  return `${label} in Cockpit`;
}

export function group(v) {
  if (v.status === "pending_approval") return "pending";
  if (v.status === "expired") return "expired";
  if (v.slackCard === "frozen" || v.slackCard === "unposted") return "frozen";
  return "deciding";
}

export function step(action) {
  if (action === "Done") return null;
  if (action === "SlackUnauthorizedOrBadDigestClick") return null;
  if (action === "SlackStaleClickAfterResolved") return null;
  if (action === "SlackPostCard") return "bot posts Slack card";
  if (action === "SaveSlackCardRef") return "server saves Slack message ID";
  if (action === "CockpitApprove") return "human approves in Cockpit";
  if (action === "CockpitDecline") return "human declines in Cockpit";
  if (action === "SlackApprove") return "human approves in Slack";
  if (action === "SlackDecline") return "human declines in Slack";
  if (action === "SlackFreezeCard") return "bot freezes Slack buttons";
  if (action === "SweepExpired") return "request expires";
  return action;
}
