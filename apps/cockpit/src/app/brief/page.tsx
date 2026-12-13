"use client";

import { useEffect, useState } from "react";
import { AutonomyLadderBadge, ExecutiveAwarenessList } from "@archwayai/ui/decision";
import { Card, CardContent } from "@archwayai/ui/ui";
import { cockpitApi, type BriefResponse } from "../../lib/api";

/**
 * Strictly read-only Executive Awareness Brief: zero approval buttons by design.
 */
export default function BriefPage() {
  const [brief, setBrief] = useState<BriefResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const me = await cockpitApi.me();
        const orgId = me.orgs[0]?.id;
        if (!orgId) return;
        setBrief(await cockpitApi.getBrief(orgId));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load brief");
      }
    })();
  }, []);

  const rows = (brief?.notableDecisions ?? []).map((d) => ({
    id: d.id,
    timeLabel: new Date(d.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    actorLabel: `${d.actorLabel} (${d.channel})`,
    summary: `${d.verdict.toUpperCase()} ${d.action} on ${d.target}${d.declineReason ? ` — ${d.declineReason}` : ""}`,
    inspectHref: "/ledger",
  }));

  return (
    <div className="flex flex-col gap-6" data-read-only="true">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">
            Executive brief
          </h1>
          <p className="text-sm text-ds-muted">
            Read-only awareness of agent autonomy and recent human verdicts.
          </p>
        </div>
        <AutonomyLadderBadge rung="human_approved" />
      </div>

      {error ? <p className="text-sm text-ds-danger">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["succeeded", "pending_approval", "outcome_unknown", "denied"] as const).map((k) => (
          <Card key={k}>
            <CardContent className="py-4">
              <div className="text-xs text-ds-muted uppercase">{k.replace("_", " ")}</div>
              <div className="aui-num mt-1 text-2xl font-semibold text-ds-foreground">
                {brief?.counts[k] ?? 0}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <ExecutiveAwarenessList title="Notable human decisions" rows={rows} />
    </div>
  );
}
