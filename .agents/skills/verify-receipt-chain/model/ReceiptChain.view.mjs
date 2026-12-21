export const title = "Append-only receipt chain under concurrent writes";

export const colors = {
  empty: "blue",
  writing: "yellow",
  appended: "teal",
  verified: "purple",
};

const seqLen = (seq) => (seq && typeof seq === "object" ? Object.keys(seq).length : 0);

export function state(v) {
  const n1 = seqLen(v.chain1);
  const n2 = seqLen(v.chain2);
  const busy = v.lock1 !== "none" || v.lock2 !== "none";
  if (n1 === 0 && n2 === 0) {
    return busy ? "Lock held, preparing first receipt" : "Empty ledger";
  }
  if (busy) {
    return v.lock1 !== "none" && v.lock2 !== "none"
      ? "Both org locks active in parallel"
      : "Org lock held, chaining next receipt";
  }
  if (v.w1Stage === "done" && v.w2Stage === "done") {
    return v.tamperBlocked ? "Chain verified (tamper blocked)" : "All writes committed";
  }
  return n2 > 0 ? "Org 2 receipt committed" : "Org 1 receipts committed";
}

export function group(v) {
  const n1 = seqLen(v.chain1);
  const n2 = seqLen(v.chain2);
  if (n1 === 0 && n2 === 0 && v.lock1 === "none" && v.lock2 === "none") return "empty";
  if (v.lock1 !== "none" || v.lock2 !== "none") return "writing";
  if (v.w1Stage === "done" && v.w2Stage === "done") return "verified";
  return "appended";
}

export function step(action) {
  if (action === "Done") return null;
  if (action === "W1AcquireLock" || action === "W2AcquireLockOrg1") {
    return "writer acquires org 1 lock";
  }
  if (action === "W2AcquireLockOrg2") return "writer acquires org 2 lock";
  if (action === "W1ReadHead" || action === "W2ReadHead") return "writer reads latest head hash";
  if (action === "W1CommitBatch") return "writer commits 2 chained receipts";
  if (action === "W2CommitSingle") return "writer commits 1 chained receipt";
  if (action === "W1Rollback") return "transaction rolls back and releases lock";
  if (action === "TamperAttemptBlocked") return "DB trigger blocks update or delete";
  return action;
}
