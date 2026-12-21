"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, Input } from "@archwayai/ui/ui";
import { cockpitApi, type ControlsResponse } from "../../lib/api";
import { humanizeScope } from "../../lib/format";
import {
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  writeStoredOrgId,
} from "../../lib/org-selection";

export default function ControlsPage() {
  const [orgId, setOrgId] = useState<string | null>(null);
  const [controls, setControls] = useState<ControlsResponse | null>(null);
  const [policyText, setPolicyText] = useState("");
  const [switchReason, setSwitchReason] = useState("");
  const [newKeyName, setNewKeyName] = useState("");
  const [newAgentId, setNewAgentId] = useState("support-agent");
  const [newKeyEnv, setNewKeyEnv] = useState<"dev" | "live">("dev");
  const [mintedKey, setMintedKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const me = await cockpitApi.me();
    const activeOrg = resolveSelectedOrgId(me.orgs, {
      queryOrg: readUrlOrgParam(),
      storedOrg: readStoredOrgId(),
    });
    setOrgId(activeOrg);
    writeStoredOrgId(activeOrg);
    if (!activeOrg) return;
    const c = await cockpitApi.getControls(activeOrg);
    setControls(c);
    setPolicyText(JSON.stringify(c.policy.rules, null, 2));
  }, []);

  useEffect(() => {
    void load().catch((e) => setMessage(e instanceof Error ? e.message : "Sign in required"));
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOrgChange = () => {
      setMintedKey(null);
      setMessage(null);
      void load().catch((e) => setMessage(e instanceof Error ? e.message : "Sign in required"));
    };
    window.addEventListener(ORG_CHANGE_EVENT, onOrgChange);
    window.addEventListener("popstate", onOrgChange);
    return () => {
      window.removeEventListener(ORG_CHANGE_EVENT, onOrgChange);
      window.removeEventListener("popstate", onOrgChange);
    };
  }, [load]);

  async function savePolicy() {
    if (!orgId) return;
    try {
      const rules = JSON.parse(policyText) as ControlsResponse["policy"]["rules"];
      const res = await cockpitApi.updatePolicy(orgId, rules);
      setMessage(`Saved policy v${res.policy.version}.`);
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Invalid policy JSON");
    }
  }

  async function engageOrgStop() {
    if (!orgId) return;
    try {
      await cockpitApi.engageSwitch(orgId, {
        scope: "org",
        reason: switchReason.trim() || "Paused from Cockpit",
      });
      setSwitchReason("");
      setMessage("Paused all agents.");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not pause agents");
    }
  }

  async function releaseStop(switchId: string) {
    if (!orgId) return;
    try {
      await cockpitApi.releaseSwitch(orgId, switchId);
      setMessage("Resumed agents.");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not resume agents");
    }
  }

  async function mintKey() {
    if (!orgId || !newKeyName.trim()) return;
    try {
      const res = await cockpitApi.createApiKey(orgId, {
        name: newKeyName.trim(),
        agentId: newAgentId.trim() || "default-agent",
        env: newKeyEnv,
      });
      setMintedKey(res.rawKey);
      setNewKeyName("");
      setMessage(`Created key ${res.prefix}.`);
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not create API key");
    }
  }

  async function revokeKey(keyId: string) {
    if (!orgId) return;
    try {
      await cockpitApi.revokeApiKey(orgId, keyId);
      setMessage("Revoked API key.");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not revoke API key");
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">Controls</h1>
        <p className="mt-0.5 text-sm text-ds-muted">
          Manage agent stops, policy rules, and API keys. Every change is logged in Receipts.
        </p>
      </div>

      {message ? <p className="text-sm font-medium text-ds-info">{message}</p> : null}

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">
            Kill switches
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {controls?.activeSwitches.length ? (
            controls.activeSwitches.map((sw) => (
              <div
                key={sw.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ds-danger/40 bg-ds-subtle p-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="err">{humanizeScope(sw.scope)} paused</Badge>
                  <span className="text-ds-foreground">{sw.reason}</span>
                </div>
                <Button size="sm" variant="secondary" onClick={() => void releaseStop(sw.id)}>
                  Resume
                </Button>
              </div>
            ))
          ) : (
            <p className="text-sm text-ds-muted">No active stops. Agents can run normally.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Reason to pause all agents"
              placeholder="Reason to pause all agents"
              value={switchReason}
              onChange={(e) => setSwitchReason(e.target.value)}
              className="min-w-[14rem] flex-1"
            />
            <Button variant="danger" onClick={() => void engageOrgStop()}>
              Pause all agents
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">
            Policy rules
          </h2>
          <Badge tone="neutral">v{controls?.policy.version ?? 1}</Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <textarea
            aria-label="Policy JSON rules"
            rows={10}
            className="aui-mono w-full rounded-md border border-ds-line-strong bg-ds-card p-3 text-xs text-ds-foreground"
            value={policyText}
            onChange={(e) => setPolicyText(e.target.value)}
          />
          <div>
            <Button variant="ink" size="sm" onClick={() => void savePolicy()}>
              Save policy
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">API keys</h2>
          <p className="text-xs text-ds-muted">
            Agents use these keys to log or propose actions. Keys cannot approve requests.
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Key name"
              placeholder="Key name"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="min-w-[12rem] flex-1"
            />
            <Input
              aria-label="Agent ID"
              placeholder="Agent ID"
              value={newAgentId}
              onChange={(e) => setNewAgentId(e.target.value)}
              className="min-w-[10rem] flex-1"
            />
            <select
              aria-label="Key environment"
              value={newKeyEnv}
              onChange={(e) => setNewKeyEnv(e.target.value === "live" ? "live" : "dev")}
              className="h-9 rounded-ds-sm border border-ds-line-strong bg-ds-card px-3 text-sm text-ds-foreground"
            >
              <option value="dev">Development</option>
              <option value="live">Production</option>
            </select>
            <Button variant="primary" size="sm" onClick={() => void mintKey()}>
              Create key
            </Button>
          </div>
          {mintedKey ? (
            <div className="rounded-md border border-ds-accent/40 bg-ds-subtle p-3 text-xs break-all">
              Copy this key now. It will not be shown again.{" "}
              <code className="aui-mono font-semibold">{mintedKey}</code>
            </div>
          ) : null}
          <div className="flex flex-col gap-1 text-xs text-ds-muted">
            {(controls?.apiKeys ?? []).length === 0 ? (
              <p className="py-2 text-xs text-ds-muted">No API keys created yet.</p>
            ) : (
              (controls?.apiKeys ?? []).map((k) => (
                <div
                  key={k.id}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-ds-line py-2 last:border-b-0"
                >
                  <span className="min-w-0 break-all">
                    <strong className="text-ds-foreground">{k.name}</strong> · {k.agentId}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="aui-mono">{k.prefix}...</span>
                    {k.revokedAt ? (
                      <Badge tone="neutral">Revoked</Badge>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => void revokeKey(k.id)}>
                        Revoke
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
