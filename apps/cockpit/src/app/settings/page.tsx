"use client";
import { Card, CardContent } from "@archwayai/ui/ui";
import { RouteButton } from "../../components/route-button";
import { useWorkspace } from "../../components/workspace";
import { withOrgParam } from "../../lib/org-selection";
export default function General() {
  const { org } = useWorkspace();
  return (
    <div className="stack max-w-3xl">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2>Who can approve</h2>
            <p className="text-[0.8125rem] leading-[1.125rem] text-ds-muted">
              Owners, administrators and approvers can decide requests.
            </p>
          </div>
          <RouteButton href={withOrgParam("/rules", org.id)}>Open rules</RouteButton>
        </CardContent>
      </Card>
    </div>
  );
}
