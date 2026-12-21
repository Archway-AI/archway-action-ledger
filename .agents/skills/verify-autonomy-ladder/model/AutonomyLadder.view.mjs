export const title = "Agent feedback and autonomy graduation flow";

export const colors = {
  shadow: "blue",
  review: "yellow",
  ready: "teal",
  auto: "purple",
  demoted: "orange",
};

function currentRung(v) {
  if (v.policyMode === "auto") return "policy_autonomous_capped";
  if (v.observedOnly && v.policyMode !== "require_approval") return "shadow";
  return "human_approved";
}

function isEligible(v) {
  return (
    currentRung(v) === "human_approved" &&
    v.clean >= 2 &&
    v.edits === 0 &&
    v.penalized === 0 &&
    v.rollbacks === 0
  );
}

export function state(v) {
  const rung = currentRung(v);
  if (rung === "shadow") return "Shadow mode (observed)";
  if (rung === "human_approved") {
    if (v.systemDemoted) {
      return v.rollbacks > 0
        ? "Auto-demoted to approval (rollback)"
        : "Auto-demoted to approval (drift)";
    }
    if (isEligible(v)) return "Ready to promote in Controls";
    if (v.rollbacks > 0 || v.edits > 0 || v.penalized > 0) {
      return "Human-approved (needs review)";
    }
    return "Human-approved";
  }
  return "Autonomous (capped)";
}

export function group(v) {
  const rung = currentRung(v);
  if (rung === "shadow") return "shadow";
  if (rung === "human_approved") {
    if (v.systemDemoted) return "demoted";
    return isEligible(v) ? "ready" : "review";
  }
  return "auto";
}

export function step(action) {
  if (action === "Done") return null;
  if (action === "RecordShadowClean") return null;
  if (action === "RecordTimingOnlyDecline") return null;
  if (action === "EnableHumanApprovalGate") return "admin turns on approval gate";
  if (action === "RecordCleanSignal") return "human approves or marks good call";
  if (action === "RecordDirection") return "human leaves guidance";
  if (action === "RecordPenalizedCorrection") return "human flags issue";
  if (action === "RecordRollback") return "delayed outcome reports rollback";
  if (action === "HumanPromoteToAuto") return "human promotes policy to auto";
  return action;
}
