import { Notice } from "../../components/workspace";

import type { CockpitAction, CockpitReceipt, MeResponse } from "../../lib/api";
import { conflictText, type Conflict } from "./decision";

export function ConflictNotice({
  conflict,
  record,
  user,
  dismiss,
  panel = false,
  pauseReason,
}: {
  conflict: Conflict;
  record?: { action: CockpitAction; receipts: CockpitReceipt[] };
  user?: MeResponse["user"];
  dismiss: () => void;
  panel?: boolean;
  pauseReason?: string | undefined;
}) {
  const message = conflictText(conflict, record?.action, record?.receipts, user);
  const headline = message.match(/^Your [^.]+ did not count\./)?.[0];
  return (
    <Notice
      action={
        <button
          className={
            panel
              ? "basis-full text-right text-ds-muted text-[0.8125rem] font-medium underline"
              : "text-ds-muted text-[0.8125rem] font-medium underline"
          }
          onClick={dismiss}
        >
          Dismiss
        </button>
      }
    >
      {headline ? (
        <>
          <strong>{headline}</strong>{" "}
          <span className="text-ds-muted">
            {message.slice(headline.length).trim()} {pauseReason}
          </span>
        </>
      ) : (
        message
      )}
    </Notice>
  );
}
