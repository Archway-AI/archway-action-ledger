import { type DeclineReasonCode } from "@archwayai/ui/decision";
import { ApiError, type CockpitAction, type CockpitReceipt, type MeResponse } from "../../lib/api";
import { actionStatus, humanizeStatus } from "../../lib/format";

export function decision(
  verdict: "approve" | "decline",
  payloadSha256: string,
  reason: DeclineReasonCode,
  note: string,
) {
  return {
    verdict,
    payloadSha256,
    ...(verdict === "decline" ? { declineReason: reason, note: note || undefined } : {}),
  };
}
export type Conflict = {
  dismissed?: boolean;
  reread?: boolean;
  error: ApiError | null;
  action: CockpitAction;
  attempt: string;
};

function timeOf(event: CockpitReceipt) {
  if (!Number.isFinite(Date.parse(event.createdAt))) return "Not supplied";
  return new Date(event.createdAt).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
export function conflictText(
  { error, attempt, reread, action }: Conflict,
  current?: CockpitAction,
  receipts?: CockpitReceipt[],
  user?: MeResponse["user"],
) {
  if (!error)
    return (
      (attempt === "result"
        ? "Your result may have been recorded."
        : "Your decision may have taken effect.") + " Check the request before you try again."
    );
  if (error.code === "payload_digest_mismatch")
    return reread && current && current.payloadSha256 !== action.payloadSha256
      ? current.amountCents !== action.amountCents
        ? "Your earlier decision did not count. The request shows the updated amount."
        : "Your earlier decision did not count. The request shows the updated details."
      : "This request changed. Read it again before you decide.";
  const prefix = "Your " + attempt + " did not count. ";
  if (error.code === "kill_switch_active")
    return prefix + "Approval is paused. Check Stop switches.";
  if (error.code === "not_reconcilable") {
    const result = receipts?.find((r) => r.verb === "action.reconciled");
    if (result && user?.name && result.actorType === "human" && user.userId === result.actorId) {
      return prefix + user.name + " recorded the result at " + timeOf(result) + ".";
    }
    return (
      prefix +
      "Someone else recorded the result first." +
      (current
        ? " Current state: " + humanizeStatus(current.status) + "."
        : " Check the request history.")
    );
  }
  if (error.code !== "action_already_decided")
    return prefix + (error.message || "Check the current request.");
  const event = receipts?.find((r) => r.verb === "action.declined" || r.verb === "action.approved");
  const status = current ? actionStatus(current) : error.currentStatus;
  if (status === "expired") return prefix + "This request expired.";
  if (event && user?.name && event.actorId === user.userId && event.actorType === "human") {
    return (
      prefix +
      user.name +
      (event.verb === "action.declined" ? " declined" : " approved") +
      " this at " +
      timeOf(event) +
      "."
    );
  }
  const state = event?.verb === "action.declined" ? "declined" : status;
  return (
    prefix +
    "Someone else decided first." +
    (state ? " Current state: " + humanizeStatus(state) + "." : " Check the request history.")
  );
}
