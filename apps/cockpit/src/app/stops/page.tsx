"use client";
import * as UI from "@archwayai/ui/ui";
import { TriangleAlert } from "lucide-react";
import { TableName } from "../../components/table-name";
import Link from "next/link";
import { withOrgParam } from "../../lib/org-selection";
import { useState } from "react";
import { cockpitApi, type ControlsResponse } from "../../lib/api";
import * as workspace from "../../components/workspace";
const pauseEffect =
  "Agents cannot start work covered by rules. Waiting approvals are on hold. People can still work. Work already started may finish.";

const agentDetails = (target: string | null | undefined) =>
  target && (
    <UI.Disclosure summary="For developers">
      Agent ID: <code>{target}</code>
    </UI.Disclosure>
  );

export default function StopsPage() {
  const { org, orgLabel, controls, requests } = workspace.useWorkspace();
  const { run, busy, error, message, setError } = workspace.useMutation();
  const [agent, setAgent] = workspace.useParam("pause");
  const [agentReason, setAgentReason] = useState("");
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState<"all" | ControlsResponse["activeSwitches"][number]>();
  const leaveDialog = workspace.useGuard(!!(reason || agentReason));
  const keys = withOrgParam("/agents", org.id);
  const stops = controls.data?.activeSwitches;
  if (!stops || !controls.data) return null;
  const agents = workspace.knownAgents(controls.data, requests.data?.actions ?? []);
  const paused = (id: string) =>
    stops.some((s) => s.scope === "org" || (s.scope === "agent" && s.target === id));
  const display = (id: string) => workspace.agentName(id, requests.data?.actions ?? []);
  function targetName(s: ControlsResponse["activeSwitches"][number]) {
    if (s.scope === "org") return "All agents";
    if (!s.target) return s.target;
    return s.scope === "agent" ? display(s.target) : workspace.words(s.target);
  }
  const stale = Boolean(controls.error);
  const allPaused = stale ? "Last check · All agents were paused." : "All agents are paused.";
  const stopHeading = stale ? "Stops at last check" : "Active stops";
  const warning = stale && <span role="alert">Stop status may have changed. </span>;
  const releasingAgent =
    choice && choice !== "all" && choice.scope === "agent" ? choice.target : null;
  const can = workspace.mayManage(org);
  const globalStop = stops.find((s) => s.scope === "org");
  return (
    <div className="stack" data-unsaved={!!(reason || agentReason)}>
      {leaveDialog}
      <workspace.Success message={message} />
      {!can && (
        <p className="text-[0.8125rem] text-ds-dim">
          Only owners and administrators can change stops.
        </p>
      )}
      {!stops.length && (
        <UI.Badge tone={stale ? "warn" : "ok"}>
          {stale ? "No stops at last check." : "No stops are on. Agents run as their rules allow."}
        </UI.Badge>
      )}
      {globalStop && (
        <div
          role="alert"
          className="pause-notice flex flex-col items-start gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between md:rounded-lg md:border md:border-ds-edge md:bg-ds-rail md:px-4 md:py-3"
        >
          <TriangleAlert size={16} aria-hidden className="hidden md:block text-ds-warning" />
          <span className="flex-1 text-[0.8125rem] text-ds-muted">
            <strong className="hidden md:inline text-sm text-ds-foreground">{allPaused}</strong>
            <span className="block mb-2 md:hidden">
              <UI.Badge tone="warn">{allPaused}</UI.Badge>
            </span>{" "}
            “{globalStop.reason}”
          </span>
          {reason && <span>Draft reason · {reason}</span>}
          {can && (
            <UI.Button
              variant={choice || agent ? "secondary" : "primary"}
              disabled={busy}
              onClick={() => setChoice(globalStop)}
            >
              Resume agents
            </UI.Button>
          )}
        </div>
      )}
      {!globalStop && can && (
        <UI.Card>
          <UI.CardHeader>
            <UI.CardTitle>Pause all agents</UI.CardTitle>
          </UI.CardHeader>
          <UI.CardContent className="stack gap-3!">
            <p className="max-w-[44rem] leading-5">{pauseEffect}</p>
            <div className="grid gap-2 md:grid-cols-[minmax(0,27.5rem)_auto] md:items-center md:justify-start">
              <label className="field-label grid gap-1.5">
                Reason
                <UI.Input
                  maxLength={500}
                  placeholder="Why are you stopping them?"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <small>Up to 500 characters.</small>
              </label>
              <UI.Button
                className="justify-self-start"
                variant={choice || agent ? "secondary" : "primary"}
                disabled={busy || !reason.trim()}
                onClick={() => {
                  setError("");
                  setChoice("all");
                }}
              >
                Pause all agents
              </UI.Button>
            </div>
          </UI.CardContent>
        </UI.Card>
      )}
      <div className="grid gap-2">
        <h2 className="text-[0.9375rem] font-semibold!">Each agent</h2>
        <small>
          Agents from keys, loaded requests and active stops. Action-specific stops still apply.
        </small>
        <UI.DataTable
          label="Known agents"
          rows={agents}
          rowId={(id) => id}
          columns={[
            {
              id: "agent",
              label: "Agent",
              width: "var(--agent-column, auto)",
              phone: "primary",
              cell: (id) => (
                <strong>
                  <TableName>{display(id)}</TableName>
                </strong>
              ),
              detail: (id) => (display(id) !== id ? <TableName>{id}</TableName> : null),
            },
            {
              id: "state",
              label: stale ? "Last known state" : "State",
              phone: "state",
              cell: (id) => (paused(id) ? <UI.Badge tone="warn">Paused</UI.Badge> : "-"),
            },
          ]}
          rowActions={
            can
              ? (id) =>
                  paused(id) ? null : (
                    <UI.Button
                      disabled={busy || id.length > 256}
                      onClick={() => {
                        setAgent(id);
                        setError("");
                      }}
                    >
                      Pause
                    </UI.Button>
                  )
              : undefined
          }
        />
      </div>
      {stops.length > 0 && (
        <>
          <h2>{stopHeading}</h2>
          <UI.DataTable
            label={stopHeading}
            rows={stops}
            rowId={(s) => s.id}
            columns={[
              {
                id: "scope",
                label: "Paused",
                width: "24%",
                cell: (s) => <span className="max-sm:font-medium">{targetName(s)}</span>,
              },
              { id: "why", label: "Reason", cell: (s) => s.reason },
            ]}
            rowActions={
              can
                ? (s) => (
                    <UI.Button disabled={busy} onClick={() => setChoice(s)}>
                      Resume
                    </UI.Button>
                  )
                : undefined
            }
          />
        </>
      )}
      <Link className="underline justify-self-start text-[0.8125rem] text-ds-muted" href={keys}>
        Agents and keys
      </Link>

      {agent && can && (
        <workspace.Confirm
          title={"Pause " + display(agent) + "?"}
          label="Pause agent"
          details={agentDetails(agent)}
          busy={busy}
          blocked={
            !agentReason.trim() || paused(agent) || agent.length > 256 || !agents.includes(agent)
          }
          quietError
          error={error}
          onCancel={() => {
            setAgent("");
            setAgentReason("");
            setError("");
          }}
          onConfirm={() =>
            run(async () => {
              await cockpitApi.engageSwitch(org.id, {
                scope: "agent",
                target: agent,
                reason: agentReason.trim(),
              });
              setAgent("");
              setAgentReason("");
              return display(agent) + " paused.";
            }, "pause")
          }
        >
          {warning}
          {!agents.includes(agent) && (
            <span role="alert">This agent is not in the loaded roster. </span>
          )}
          {paused(agent) && (
            <span role="alert">{stale ? "Paused at last check. " : "Already paused. "}</span>
          )}
          {orgLabel} · Only {display(agent)} will be paused. {pauseEffect}
          <label className="field-label grid gap-1.5 mt-3 text-ds-foreground">
            Reason
            <UI.Input
              maxLength={500}
              value={agentReason}
              onChange={(e) => setAgentReason(e.target.value)}
            />
            <small>Required. Up to 500 characters.</small>
          </label>
        </workspace.Confirm>
      )}
      {choice && can && (
        <workspace.Confirm
          busy={busy}
          quietError
          error={error}
          blocked={
            choice === "all"
              ? stops.some((s) => s.scope === "org")
              : !stops.some((s) => s.id === choice.id)
          }
          title={
            choice === "all"
              ? "Pause all agents?"
              : releasingAgent
                ? "Release the stop on " + display(releasingAgent) + "?"
                : "Release this stop?"
          }
          details={agentDetails(releasingAgent)}
          label={choice === "all" ? "Pause all agents" : "Resume"}
          onCancel={() => {
            setChoice(undefined);
            setError("");
          }}
          onConfirm={() =>
            run(
              async () => {
                if (choice === "all") {
                  await cockpitApi.engageSwitch(org.id, { scope: "org", reason: reason.trim() });
                  setReason("");
                } else await cockpitApi.releaseSwitch(org.id, choice.id);
                setChoice(undefined);
                return choice === "all"
                  ? "All agents paused."
                  : "Stop released. Agent and action stops still apply.";
              },
              choice === "all" ? "pause" : "release",
            )
          }
        >
          {warning}
          {choice === "all"
            ? `${orgLabel}. Reason: ${reason}. ${pauseEffect}`
            : `${orgLabel}. ${choice.scope === "action" ? "Action " + choice.target + ". " : ""}Reason: ${choice.reason}. Other stops still apply.`}
        </workspace.Confirm>
      )}
    </div>
  );
}
