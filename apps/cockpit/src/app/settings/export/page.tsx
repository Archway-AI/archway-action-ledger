"use client";
import { useState } from "react";
import { Button, Card, CardHeader, CardTitle, Disclosure, CodeBlock } from "@archwayai/ui/ui";
import { useWorkspace } from "../../../components/workspace";
import { downloadBundle, downloadFeedback } from "../../../lib/exports";
import { cockpitApi } from "../../../lib/api";
export default function Exports() {
  const { org } = useWorkspace();
  const [error, setError] = useState("");
  return (
    <div className="stack max-w-3xl">
      <Card>
        <CardHeader>
          <CardTitle>Export</CardTitle>
        </CardHeader>
        <div className="setting-row">
          <div>
            <strong>Receipts</strong>
            <p>All receipts, with what is needed to check them.</p>
          </div>
          <Button onClick={() => downloadBundle(org.id, setError)}>Export receipts</Button>
        </div>
        {error && (
          <p className="px-4 pb-3" role="alert">
            {error}
          </p>
        )}
        <div className="setting-row">
          <div>
            <strong>Feedback</strong>
            <p>Up to 200 recent entries, with reasons and notes.</p>
          </div>
          <Button onClick={() => downloadFeedback(cockpitApi.feedbackExportUrl(org.id))}>
            Export feedback
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Check an export</CardTitle>
        </CardHeader>
        <div className="p-4 space-y-2">
          <p>Check a complete export without signing in.</p>
          <Disclosure className="export-command" summary="For developers">
            <CodeBlock code="action-ledger verify-receipt action-ledger-receipts.json" />
          </Disclosure>
        </div>
      </Card>
    </div>
  );
}
