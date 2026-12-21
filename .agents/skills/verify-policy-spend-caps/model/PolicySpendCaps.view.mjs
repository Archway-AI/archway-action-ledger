export const title = "Policy gate, daily spend cap, and idempotency flow";

export const colors = {
  idle: "blue",
  evaluating: "yellow",
  auto: "teal",
  gated: "orange",
  blocked: "pink",
  settled: "purple",
};

export function state(v) {
  if (v.reqAStage === "idle" && v.reqBStage === "idle") {
    return v.killSwitch ? "Agents paused" : "Ready for proposals";
  }
  if (v.reqAStage === "locked" || v.reqBStage === "locked") {
    return "Checking policy and daily cap";
  }
  if (v.reqAStage === "done" && v.reqBStage === "done") {
    if (v.killSwitch) return v.hookViolated ? "Blocked (alert logged)" : "Blocked by stop";
    if (v.reqAResult === "conflict" || v.reqBResult === "conflict") {
      return "Idempotency conflict (409)";
    }
    if (v.reqAResult === "replayed" || v.reqBResult === "replayed") {
      return "Replayed without double spend";
    }
    if (
      v.dailyAutoSpend > 0 &&
      (v.reqAResult === "require_approval" || v.reqBResult === "require_approval")
    ) {
      return "Cap reached, next routed to human";
    }
    if (v.dailyAutoSpend > 0) return "Auto-allowed within cap";
    return "Routed to human approval";
  }
  if (v.killSwitch) return "First blocked by stop";
  if (v.dailyAutoSpend > 0) return "First auto-allowed";
  return "First routed to human";
}

export function group(v) {
  if (v.reqAStage === "idle" && v.reqBStage === "idle") return v.killSwitch ? "blocked" : "idle";
  if (v.reqAStage === "locked" || v.reqBStage === "locked") return "evaluating";
  if (v.killSwitch) return "blocked";
  if (
    v.reqAResult === "conflict" ||
    v.reqBResult === "conflict" ||
    v.reqAResult === "replayed" ||
    v.reqBResult === "replayed"
  ) {
    return "settled";
  }
  if (v.dailyAutoSpend > 0) return "auto";
  return "gated";
}

export function step(action, from, to) {
  if (action === "Done") return null;
  if (action === "ReqAAcquireLocks" || action === "ReqBAcquireLocks") {
    return "proposal acquires spend lock";
  }
  if (action === "ReqAEvaluateAndCommit" || action === "ReqBEvaluateAndCommit") {
    const newConflict =
      (to.reqAResult === "conflict" && from.reqAResult !== "conflict") ||
      (to.reqBResult === "conflict" && from.reqBResult !== "conflict");
    if (newConflict) return "key reused with different payload";
    const newReplay =
      (to.reqAResult === "replayed" && from.reqAResult !== "replayed") ||
      (to.reqBResult === "replayed" && from.reqBResult !== "replayed");
    if (newReplay) return "same key replayed";
    if (to.killSwitch) return "blocked by active stop";
    if (to.dailyAutoSpend > from.dailyAutoSpend) return "auto-allowed under cap";
    return "sent to Needs you";
  }
  if (action === "HookRecordUnderKillSwitch") return "bypass logged as policy alert";
  return action;
}
