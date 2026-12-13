"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent } from "@archwayai/ui/ui";
import { cockpitApi, type CockpitReceipt } from "../../lib/api";

function receiptHighlights(body: Record<string, unknown>): string[] {
  const parts: string[] = [];
  for (const key of [
    "declineReason",
    "resolution",
    "providerRef",
    "decision",
    "policyReason",
    "reason",
    "scope",
    "policyVersion",
  ] as const) {
    const v = body[key];
    if (v !== undefined && v !== null && String(v).length > 0) {
      parts.push(`${key}: ${String(v)}`);
    }
  }
  return parts;
}

export default function LedgerPage() {
  const [receipts, setReceipts] = useState<CockpitReceipt[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [headHash, setHeadHash] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const me = await cockpitApi.me();
      const orgId = me.orgs[0]?.id;
      if (!orgId) return;
      const res = await cockpitApi.listReceipts(orgId);
      setReceipts(res.receipts.toReversed());
      setChainOk(res.verification.ok);
      setHeadHash(res.verification.headHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load receipts");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function downloadBundle() {
    const blob = new Blob([JSON.stringify({ receipts: receipts.toReversed() }, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "action-ledger-receipts.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">
            Receipt ledger
          </h1>
          <p className="text-sm text-ds-muted">
            Append-only, PII-free, SHA-256 hash-chained audit trail verifiable offline via{" "}
            <code className="aui-mono">action-ledger verify-receipt</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {chainOk !== null ? (
            <Badge tone={chainOk ? "ok" : "err"}>
              {chainOk ? `Chain verified (${receipts.length})` : "Chain integrity error"}
            </Badge>
          ) : null}
          <Button variant="secondary" size="sm" onClick={downloadBundle}>
            Export JSON
          </Button>
        </div>
      </div>

      {headHash ? (
        <p className="aui-mono break-all text-xs text-ds-muted">Head hash: {headHash}</p>
      ) : null}
      {error ? <p className="text-sm text-ds-danger">{error}</p> : null}

      <div className="flex flex-col gap-2">
        {receipts.map((r) => {
          const details = receiptHighlights(r.body);
          return (
            <Card key={r.id} className="min-w-0 overflow-hidden">
              <CardContent className="flex flex-col gap-2 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="aui-mono text-xs text-ds-muted">#{r.seq}</span>
                    <Badge tone="neutral">{r.verb}</Badge>
                    <span className="break-all text-ds-foreground">
                      {r.actorType}:{r.actorId}
                    </span>
                    {r.actionId ? (
                      <span className="aui-mono break-all text-xs text-ds-muted">{r.actionId}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ds-muted">
                    <span className="aui-mono">{r.hash.slice(0, 14)}…</span>
                    <span>{new Date(r.createdAt).toLocaleString()}</span>
                  </div>
                </div>
                {details.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 text-xs text-ds-muted">
                    {details.map((d) => (
                      <span
                        key={d}
                        className="aui-mono break-all rounded bg-ds-subtle px-2 py-0.5 text-ds-foreground"
                      >
                        {d}
                      </span>
                    ))}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
