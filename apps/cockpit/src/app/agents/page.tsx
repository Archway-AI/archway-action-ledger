"use client";
import { TableName } from "../../components/table-name";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogFooter,
  DialogDescription,
  Disclosure,
} from "@archwayai/ui/ui";
import { Panel, usePhoneLayout } from "../../components/panel";
import { useState, type ReactNode } from "react";
import { PageActions } from "@archwayai/ui/frame";
import { DataTable, Input, Button, Badge, RadioGroup, SecretOnce } from "@archwayai/ui/ui";
import { cockpitApi, type ControlsResponse } from "../../lib/api";
import {
  Confirm,
  Success,
  useWorkspace,
  agentName,
  knownAgents,
  useMutation,
  mayManage,
  useParam,
  useRecordParam,
  date,
  useGuard,
  requestLeave,
} from "../../components/workspace";
export default function AgentsPage() {
  const { org, controls, requests } = useWorkspace();
  const display = (id: string) => agentName(id, requests.data?.actions ?? []);
  const { run, busy, error, message, setError } = useMutation();
  const [agent, filter] = useParam("agent");
  const [adding, add, remember] = useRecordParam("new");
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [env, setEnv] = useState<"dev" | "live">("dev");
  const [secret, setSecret] = useState("");
  const [revoke, setRevoke] = useState<ControlsResponse["apiKeys"][number]>();
  const dirty = !!adding && (!!name || id !== "" || env !== "dev");
  const leaveDialog = useGuard(dirty);
  const keys = controls.data?.apiKeys;
  if (!keys || !controls.data) return null;
  const agents = knownAgents(controls.data, requests.data?.actions ?? []).filter(
    (agentId) => !agent || agentId === agent,
  );
  const can = mayManage(org);
  const rows = keys.filter((k) => !agent || k.agentId === agent);
  function close() {
    add("");
    setName("");
    setId("");
    setEnv("dev");
    setError("");
  }
  function cancel() {
    if (!busy) requestLeave(close);
  }
  return (
    <div className="stack" data-unsaved={dirty}>
      {leaveDialog}
      {can ? (
        <PageActions>
          <Button
            variant="primary"
            disabled={busy}
            onClickCapture={remember}
            onClick={() => add("1")}
          >
            Create key
          </Button>
        </PageActions>
      ) : (
        <p className="text-[0.8125rem] text-ds-dim">
          Only owners and administrators can manage keys.
        </p>
      )}
      <Success message={message} />
      {agent && (
        <div className="flex flex-wrap items-center gap-2">
          <strong>{display(agent)}</strong>
          <Button onClick={() => filter("")}>Show all agents</Button>
        </div>
      )}
      <DataTable
        label="Known agents"
        rows={agents}
        rowId={(a) => a}
        columns={[
          {
            id: "agent",
            label: "Agent",
            cell: (agentId) => <TableName>{display(agentId)}</TableName>,
          },
          {
            id: "keys",
            label: "Active keys",
            align: "right",
            phone: "state",
            cell: (a) => {
              const count = rows.filter((k) => k.agentId === a && !k.revokedAt).length;
              return (
                <>
                  {count}
                  <span className="narrow"> active {count === 1 ? "key" : "keys"}</span>
                </>
              );
            },
          },
        ]}
      />
      <small>Agents from keys, loaded requests and active stops.</small>
      <h2>API keys</h2>
      <p className="text-sm text-ds-muted">
        Live and development keys can access {org.name} and ask for approval. Keys cannot approve
        requests.
      </p>
      {!rows.length ? (
        <div className="rounded-lg border border-ds-line">
          <table aria-label="API keys" className="w-full text-left text-ds-muted text-[0.8125rem]">
            <thead className="text-xs text-ds-dim">
              <tr>
                <th className="px-4 py-2.5 font-normal">Key</th>
                <th className="px-4 py-2.5 font-normal">Agent</th>
                <th className="px-4 py-2.5 font-normal">Used for</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-ds-line">
                <td className="px-4 py-3" colSpan={3}>
                  No keys yet. Create a key to connect an agent.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <DataTable
          label="API keys"
          rows={rows}
          rowId={(k) => k.id}
          columns={[
            {
              id: "key",
              label: "Key",
              cell: (k) => (
                <span className="font-medium">
                  <TableName>{k.name}</TableName>
                </span>
              ),
              detail: (k) => date(k.createdAt),
              phone: "primary",
            },
            {
              id: "agent",
              label: "Agent",
              cell: (k) => (
                <>
                  <TableName>{display(k.agentId)}</TableName>
                  <span className="narrow"> · Created {date(k.createdAt)}</span>
                </>
              ),
              phone: "secondary",
            },
            {
              id: "env",
              label: "Used for",
              cell: (k) => (k.prefix.startsWith("al_live_") ? "Live" : "Development"),
              phone: "state",
            },
          ]}
          rowActions={(k) =>
            k.revokedAt ? (
              <Badge tone="idle">Revoked</Badge>
            ) : can ? (
              <Button disabled={busy} onClick={() => setRevoke(k)}>
                Revoke
              </Button>
            ) : null
          }
        />
      )}
      <Disclosure summary="For developers">
        {!rows.length && <p>Key prefixes and agent IDs appear here after you create a key.</p>}
        {rows.map((k) => (
          <p key={k.id}>
            {k.name} · {k.agentId} · <code>{k.prefix}</code>
          </p>
        ))}
      </Disclosure>
      {can && adding && (
        <KeyEditor
          dirty={dirty}
          cancel={cancel}
          footer={
            <>
              <Button disabled={busy} onClick={cancel}>
                Cancel
              </Button>
              <Button
                variant={env === "live" ? "danger" : "primary"}
                disabled={busy || !name.trim()}
                onClick={() =>
                  run(async () => {
                    const result = await cockpitApi.createApiKey(org.id, {
                      name: name.trim(),
                      agentId: id.trim() || "default-agent",
                      env,
                    });
                    close();
                    setSecret(result.rawKey);
                    return "Key created · " + result.prefix;
                  }, "key creation")
                }
              >
                {env === "live" ? "Create live key" : "Create development key"}
              </Button>
            </>
          }
        >
          <div className="stack">
            <label>
              Key name
              <Input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              <small>Up to 120 characters.</small>
            </label>
            <RadioGroup
              legend="Used for"
              name="env"
              value={env}
              onValueChange={(v) => setEnv(v === "live" ? "live" : "dev")}
              options={[
                { value: "dev", label: "Development" },
                { value: "live", label: "Live" },
              ]}
            />
            <div className="text-sm text-ds-muted">
              <p>Acts as {id.trim() || "default-agent"}</p>
              <p>
                Both keys grant access to {org.name}. The key is shown once. Copy it when it
                appears.
              </p>
            </div>

            <Disclosure summary="For developers">
              <label className="field-label grid gap-1.5">
                Agent ID
                <Input
                  maxLength={120}
                  placeholder="default-agent"
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                />
                <small>Optional. Up to 120 characters. If blank, uses default-agent.</small>
              </label>
            </Disclosure>
            {error && (
              <p className="text-[0.8125rem]" role="alert">
                {error}
              </p>
            )}
          </div>
        </KeyEditor>
      )}
      {secret && <SecretOnce defaultOpen reveal={() => secret} onDismiss={() => setSecret("")} />}
      {revoke && (
        <Confirm
          title={"Revoke " + revoke.name + "?"}
          label="Revoke key"
          busy={busy}
          danger
          quietError
          error={error}
          onCancel={() => {
            setRevoke(undefined);
            setError("");
          }}
          onConfirm={() =>
            run(async () => {
              await cockpitApi.revokeApiKey(org.id, revoke.id);
              setRevoke(undefined);
              return "Key revoked · " + revoke.name;
            }, "revocation")
          }
        >
          {display(revoke.agentId)} ({revoke.agentId}) will lose access through {revoke.prefix}.
          This cannot be undone.
        </Confirm>
      )}
    </div>
  );
}

function KeyEditor({
  dirty,
  cancel,
  children,
  footer,
}: {
  dirty: boolean;
  cancel: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const phone = usePhoneLayout();
  const title = "Create a key";
  if (phone)
    return (
      <Panel phonePage title={title} onClose={cancel} footer={footer}>
        <p>The agent can log work and ask for approval with it.</p>
        {children}
      </Panel>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto" data-unsaved={dirty}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>The agent can log work and ask for approval with it.</DialogDescription>
        {children}
        <DialogFooter>{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
