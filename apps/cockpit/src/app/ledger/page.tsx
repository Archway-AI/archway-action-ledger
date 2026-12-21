"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent } from "@archwayai/ui/ui";
import { cockpitApi, type CockpitReceipt } from "../../lib/api";
import {
  formatShortTimestamp,
  humanizeActor,
  humanizeReceiptDetails,
  humanizeReceiptVerb,
} from "../../lib/format";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  writeStoredOrgId,
} from "../../lib/org-selection";

export default function LedgerPage() {
  const [orgId, setOrgId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<CockpitReceipt[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [headHash, setHeadHash] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const me = await cockpitApi.me();
      const activeOrg = resolveSelectedOrgId(me.orgs, {
        queryOrg: readUrlOrgParam(),
        storedOrg: readStoredOrgId(),
      });
      setOrgId(activeOrg);
      writeStoredOrgId(activeOrg);
      if (!activeOrg) return;
      const res = await cockpitApi.listReceipts(activeOrg, { limit: 200, verify: true });
      setReceipts(res.receipts.toReversed());
      setTotalCount(res.verification.count);
      setChainOk(res.verification.ok);
      setHeadHash(res.verification.headHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load receipts");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOrgChange = () => void load();
    window.addEventListener(ORG_CHANGE_EVENT, onOrgChange);
    window.addEventListener("popstate", onOrgChange);
    return () => {
      window.removeEventListener(ORG_CHANGE_EVENT, onOrgChange);
      window.removeEventListener("popstate", onOrgChange);
    };
  }, [load]);

  async function downloadBundle() {
    if (!orgId) return;
    try {
      setError(null);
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
      const blob = new Blob([JSON.stringify({ receipts: all }, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "action-ledger-receipts.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export receipts");
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Receipts</h1>
          <p className="mt-0.5 text-sm text-ds-muted">
            Tamper-evident record of actions and approvals. Verify offline with{" "}
            <code className="aui-mono">action-ledger verify-receipt</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {chainOk !== null ? (
            <Badge tone={chainOk ? "ok" : "err"}>
              {chainOk ? `${totalCount} verified` : "Chain error"}
            </Badge>
          ) : null}
          <Button variant="secondary" size="sm" onClick={() => void downloadBundle()}>
            Export JSON
          </Button>
        </div>
      </div>

      {headHash ? (
        <div className="flex flex-wrap items-baseline gap-2 rounded-md border border-ds-line bg-ds-subtle px-3 py-2 text-xs text-ds-muted">
          <span className="font-medium">Latest hash</span>
          <code className="aui-mono break-all text-ds-foreground">{headHash}</code>
        </div>
      ) : null}
      {error ? <p className="text-sm text-ds-danger">{error}</p> : null}

      <div className="flex flex-col gap-2">
        {receipts.length === 0 && !error ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-ds-muted">
              No receipts recorded yet.
            </CardContent>
          </Card>
        ) : (
          receipts.map((r) => {
            const verbMeta = humanizeReceiptVerb(r.verb);
            const details = humanizeReceiptDetails(r.verb, r.body);
            return (
              <Card key={r.id} className="min-w-0 overflow-hidden">
                <CardContent className="flex flex-col gap-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="aui-mono text-xs text-ds-muted">#{r.seq}</span>
                      <Badge tone={verbMeta.tone}>{verbMeta.label}</Badge>
                      <span className="break-all text-xs text-ds-foreground">
                        {humanizeActor(r.actorType, r.actorId)}
                      </span>
                      {r.actionId ? (
                        <span className="aui-mono break-all text-xs text-ds-muted">
                          {r.actionId}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-ds-muted">
                      <span className="aui-mono">{r.hash.slice(0, 12)}...</span>
                      <span className="aui-num">{formatShortTimestamp(r.createdAt)}</span>
                    </div>
                  </div>
                  {details.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 text-xs text-ds-muted">
                      {details.map((d) => (
                        <span
                          key={d}
                          className="break-words rounded bg-ds-subtle px-2 py-0.5 text-ds-foreground"
                        >
                          {d}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
