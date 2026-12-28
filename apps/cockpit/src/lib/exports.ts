import { cockpitApi, failure, type CockpitReceipt } from "./api";
export function downloadFeedback(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "action-ledger-feedback.jsonl";
  a.click();
}
export async function downloadBundle(orgId: string, setExportError: (message: string) => void) {
  if (!orgId) return;
  try {
    setExportError("");
    const all: CockpitReceipt[] = [];
    let afterSeq = 0;
    let expectedCount = 0;
    while (true) {
      const page = await cockpitApi.listReceipts(orgId, { afterSeq, limit: 500 });
      expectedCount = page.verification.count;
      if (page.receipts.length === 0) break;
      all.push(...page.receipts);
      const lastSeq = page.receipts[page.receipts.length - 1]!.seq;
      if (lastSeq <= afterSeq || all.length >= expectedCount) break;
      afterSeq = lastSeq;
    }
    if (all.length !== expectedCount) throw new Error("Incomplete receipt export");
    saveJson({ receipts: all }, "action-ledger-receipts.json");
  } catch (err) {
    setExportError(failure(err, "export receipts"));
  }
}

export function saveJson(data: unknown, fileName: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
