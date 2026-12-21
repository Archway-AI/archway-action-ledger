export const title = "Action approval and warrant execution flow";

export const colors = {
  intake: "blue",
  review: "yellow",
  active: "teal",
  resolve: "orange",
  done: "purple",
};

export function state(v) {
  if (v.effectCount > 1) return "Double side effect fired";
  if (v.status === "none") return "Ready";
  if (v.status === "pending_approval") return "Needs approval";
  if (v.status === "approved") return "Approved, ready to run";
  if (v.status === "executing") {
    if (v.worker1 === "done" || v.worker2 === "done") return "Executing, completion blocked";
    if (v.worker1 === "ran" || v.worker2 === "ran") return "Effect ran, receipt pending";
    return "Running (lease claimed)";
  }
  if (v.status === "outcome_unknown") return "Outcome unknown";
  if (v.status === "succeeded" || v.status === "failed") return "Completed (receipt sealed)";
  if (v.status === "reconciled") return "Resolved by human";
  if (v.status === "denied") return "Blocked or declined";
  if (v.status === "expired") return "Expired";
  return v.status;
}

export function group(v) {
  if (v.status === "none") return "intake";
  if (v.status === "pending_approval") return "review";
  if (v.status === "approved" || v.status === "executing") return "active";
  if (v.status === "outcome_unknown") return "resolve";
  return "done";
}

export function step(action, _from, to) {
  if (action === "Done") return null;
  if (action === "EngageKillSwitch" || action === "ReleaseKillSwitch") return null;
  if (action === "ProposeAuto") return "agent proposes (auto-allowed)";
  if (action === "ProposeNeedsApproval") return "agent proposes (needs review)";
  if (action === "ProposeDenied") return "policy blocks proposal";
  if (action === "HumanApprove") return "human approves";
  if (action === "HumanDecline") return "human declines";
  if (action === "SweepPendingExpired") return "approval times out";
  if (action === "SweepWarrantExpired") return "warrant expires before receipt";
  if (action === "Worker1Verify" || action === "Worker2Verify") {
    return "agent claims execution lease";
  }
  if (action === "Worker1ExecuteEffect" || action === "Worker2ExecuteEffect") {
    return to.effectCount > 1 ? "second worker fires effect again" : "agent runs external action";
  }
  if (
    action === "Worker1CompleteSucceeded" ||
    action === "Worker2CompleteSucceeded" ||
    action === "Worker1CompleteFailed"
  ) {
    return "agent seals outcome receipt";
  }
  if (action === "Worker1CompleteUnknown") return "agent reports uncertain outcome";
  if (action === "Worker1CompleteRejected" || action === "Worker2CompleteRejected") {
    return "completion blocked by stop (awaiting expiry)";
  }
  if (action === "HumanReconcile") return "human confirms outcome";
  return action;
}
