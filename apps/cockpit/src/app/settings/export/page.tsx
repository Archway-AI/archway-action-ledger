"use client";
import { useState } from "react";
import { Button, Card, CardContent, Disclosure, CodeBlock } from "@archwayai/ui/ui";
import { useWorkspace } from "../../../components/workspace";
import { downloadBundle, downloadFeedback } from "../../../lib/exports";
import { cockpitApi } from "../../../lib/api";
export default function Exports() {
  const { org } = useWorkspace();
  const [error, setError] = useState("");
  return (
    <div className="stack max-w-3xl">
      <Card>
        <CardContent className="stack">
          <h2>Export</h2>
          <div className="flex flex-wrap gap-3 justify-between items-center">
            <div>
              <strong>Receipts</strong>
              <p>All receipts in one JSON file.</p>
            </div>
            <Button onClick={() => downloadBundle(org.id, setError)}>Export receipts</Button>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="flex flex-wrap gap-3 justify-between items-center">
            <div>
              <strong>Feedback</strong>
              <p>Up to 200 recent entries in JSONL, with reasons and notes.</p>
            </div>
            <Button onClick={() => downloadFeedback(cockpitApi.feedbackExportUrl(org.id))}>
              Export feedback
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="stack">
          <h2>Check an export</h2>
          <p>Check a complete receipts export offline with the Action Ledger CLI.</p>
          <Disclosure summary="For developers">
            <CodeBlock code="action-ledger verify-receipt action-ledger-receipts.json" />
          </Disclosure>
        </CardContent>
      </Card>
    </div>
  );
}
