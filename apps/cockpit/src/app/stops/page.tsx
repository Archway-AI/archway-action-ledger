"use client";
import { TriangleAlert } from "lucide-react";
import { TableName } from "../../components/table-name";
import Link from "next/link";
import { withOrgParam } from "../../lib/org-selection";
import { useState } from "react";
import {
  DataTable,
  Input,
  Button,
  Badge,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Disclosure,
} from "@archwayai/ui/ui";
import { cockpitApi, type ControlsResponse } from "../../lib/api";

import {
  agentName,
  words,
  knownAgents,
  Confirm,
  Success,
  useWorkspace,
  useMutation,
  mayManage,
  useGuard,
  useParam,
} from "../../components/workspace";
const pauseEffect =
  "Agents cannot start work covered by rules. Waiting approvals are on hold. People can still work. Work already started may finish.";

export default function StopsPage() {
  const { org, controls, requests } = useWorkspace();
  const { run, busy, error, message, setError } = useMutation();
  const [agent, setAgent] = useParam("pause");
  const [agentReason, setAgentReason] = useState("");
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState<"all" | ControlsResponse["activeSwitches"][number]>();
  const leaveDialog = useGuard(!!(reason || agentReason));
  const keys = withOrgParam("/agents", org.id);
  const targetName = (s: ControlsResponse["activeSwitches"][number]) =>
    s.scope === "agent" && s.target ? agentName(s.target, requests.data?.actions ?? []) : s.target;
  const stops = controls.data?.activeSwitches;
  if (!stops || !controls.data) return null;
  const agents = knownAgents(controls.data, requests.data?.actions ?? []);
  const paused = (id: string) =>
    stops.some((s) => s.scope === "org" || (s.scope === "agent" && s.target === id));
  const display = (id: string) => agentName(id, requests.data?.actions ?? []);
  const releasingAgent =
    choice && choice !== "all" && choice.scope === "agent" ? choice.target : null;
  const can = mayManage(org);
  const globalStop = stops.find((s) => s.scope === "org");
  return (
    <div className="stack" data-unsaved={!!(reason || agentReason)}>
      {leaveDialog}
      <Success message={message} />
      {!can && (
        <p className="text-[0.8125rem] text-ds-dim">
          Only owners and administrators can change stops.
        </p>
      )}
      {!stops.length && <Badge tone="ok">No stops are on. Agents run as their rules allow.</Badge>}
      {globalStop && (
        <div
          role="alert"
          className="pause-notice flex flex-col items-start gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between md:rounded-lg md:border md:border-ds-edge md:bg-ds-rail md:px-4 md:py-3"
        >
          <TriangleAlert size={16} aria-hidden className="hidden md:block text-ds-warning" />
          <span className="flex-1 text-[0.8125rem] text-ds-muted">
            <strong className="hidden md:inline text-sm text-ds-foreground">
              All agents are paused.
            </strong>
            <span className="block mb-2 md:hidden">
              <Badge tone="warn">All agents are paused.</Badge>
            </span>{" "}
            “{globalStop.reason}”
          </span>
          {reason && <span>Draft reason · {reason}</span>}
          {can && (
            <Button
              variant={choice || agent ? "secondary" : "primary"}
              disabled={busy}
              onClick={() => setChoice(globalStop)}
            >
              Resume agents
            </Button>
          )}
        </div>
      )}
      {!globalStop && can && (
        <Card>
          <CardHeader>
            <CardTitle>Pause all agents</CardTitle>
          </CardHeader>
          <CardContent className="stack gap-3!">
            <p className="max-w-[44rem] leading-5">{pauseEffect}</p>
            <div className="grid gap-2 md:grid-cols-[minmax(0,27.5rem)_auto] md:items-center md:justify-start">
              <label className="field-label grid gap-1.5">
                Reason
                <Input
                  maxLength={500}
                  placeholder="Why are you stopping them?"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <small>Up to 500 characters.</small>
              </label>
              <Button
                className="justify-self-start"
                variant={choice || agent ? "secondary" : "primary"}
                disabled={busy || !reason.trim()}
                onClick={() => {
                  setError("");
                  setChoice("all");
                }}
              >
                Pause all agents
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="grid gap-2">
        <h2 className="text-[0.9375rem] font-semibold!">Each agent</h2>
        <small>
          Agents from keys, loaded requests and active stops. Action-specific stops still apply.
        </small>
        <DataTable
          label="Known agents"
          rows={agents}
          rowId={(id) => id}
          columns={[
            {
              id: "agent",
              label: "Agent",
              width: "var(--agent-column, auto)",
              phone: "primary",
              cell: (id) => <TableName>{display(id)}</TableName>,
              detail: (id) => (display(id) !== id ? <TableName>{id}</TableName> : null),
            },
            {
              id: "state",
              label: "State",
              phone: "state",
              cell: (id) => (paused(id) ? <Badge tone="warn">Paused</Badge> : "-"),
            },
          ]}
          rowActions={
            can
              ? (id) =>
                  paused(id) ? null : (
                    <Button
                      disabled={busy || id.length > 256}
                      onClick={() => {
                        setAgent(id);
                        setError("");
                      }}
                    >
                      Pause
                    </Button>
                  )
              : undefined
          }
        />
      </div>
      {stops.length > 0 && (
        <>
          <h2>Active stops</h2>
          <DataTable
            label="Active stops"
            rows={stops}
            rowId={(s) => s.id}
            columns={[
              {
                id: "scope",
                label: "Paused",
                width: "24%",
                cell: (s) => (
                  <span className="max-sm:font-medium">
                    {s.scope === "org"
                      ? "All agents"
                      : s.scope === "action" && s.target
                        ? words(s.target)
                        : targetName(s)}
                  </span>
                ),
              },
              { id: "why", label: "Reason", cell: (s) => s.reason },
            ]}
            rowActions={
              can
                ? (s) => (
                    <Button disabled={busy} onClick={() => setChoice(s)}>
                      Resume
                    </Button>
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
        <Confirm
          title={"Pause " + display(agent) + "?"}
          label="Pause agent"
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
          {!agents.includes(agent) && (
            <span role="alert">This agent is not in the loaded roster. </span>
          )}
          {paused(agent) && <span role="alert">Already paused. </span>}
          {org.name} · Only {agent} will be paused. {pauseEffect}
          <label className="field-label grid gap-1.5 mt-3">
            Reason
            <Input
              maxLength={500}
              value={agentReason}
              onChange={(e) => setAgentReason(e.target.value)}
            />
            <small>Required. Up to 500 characters.</small>
          </label>
        </Confirm>
      )}
      {choice && can && (
        <Confirm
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
          details={
            releasingAgent && (
              <Disclosure summary="For developers">
                Agent ID: <code>{releasingAgent}</code>
              </Disclosure>
            )
          }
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
          {choice === "all"
            ? `${org.name}. Reason: ${reason}. ${pauseEffect}`
            : `${org.name}. ${choice.scope === "action" ? "Action " + choice.target + ". " : ""}Reason: ${choice.reason}. Other stops still apply.`}
        </Confirm>
      )}
    </div>
  );
}
