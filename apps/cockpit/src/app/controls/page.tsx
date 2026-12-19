"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, Input } from "@archwayai/ui/ui";
import { cockpitApi, type ControlsResponse } from "../../lib/api";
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
  const [newAgentId, setNewAgentId] = useState("agt_eve_cx");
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
      setMessage(`Policy updated to v${res.policy.version} (receipted).`);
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
        reason: switchReason.trim() || "Emergency stop from Cockpit",
      });
      setSwitchReason("");
      setMessage("Org kill switch ENGAGED (receipted). All agent actions blocked.");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed to engage kill switch");
    }
  }

  async function releaseStop(switchId: string) {
    if (!orgId) return;
    try {
      await cockpitApi.releaseSwitch(orgId, switchId);
      setMessage("Kill switch released (receipted).");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed to release kill switch");
    }
  }

  async function mintKey() {
    if (!orgId || !newKeyName.trim()) return;
    try {
      const res = await cockpitApi.createApiKey(orgId, {
        name: newKeyName.trim(),
        agentId: newAgentId.trim() || "agt_default",
        env: newKeyEnv,
      });
      setMintedKey(res.rawKey);
      setNewKeyName("");
      setMessage(`API key '${res.prefix}…' created (receipted).`);
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed to create API key");
    }
  }

  async function revokeKey(keyId: string) {
    if (!orgId) return;
    try {
      await cockpitApi.revokeApiKey(orgId, keyId);
      setMessage("API key revoked immediately (receipted).");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed to revoke API key");
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ds-foreground">
          Policy, kill switch &amp; keys
        </h1>
        <p className="text-sm text-ds-muted">
          Every change here is receipted in the organization&apos;s append-only hash chain.
        </p>
      </div>

      {message ? <p className="text-sm font-medium text-ds-info">{message}</p> : null}

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">
            Emergency kill switch
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {controls?.activeSwitches.length ? (
            controls.activeSwitches.map((sw) => (
              <div
                key={sw.id}
                className="flex items-center justify-between rounded-md border border-ds-danger/40 bg-ds-subtle p-3 text-sm"
              >
                <div>
                  <Badge tone="err">{sw.scope} STOP</Badge>{" "}
                  <span className="ml-2 text-ds-foreground">{sw.reason}</span>
                </div>
                <Button size="sm" variant="secondary" onClick={() => void releaseStop(sw.id)}>
                  Release switch
                </Button>
              </div>
            ))
          ) : (
            <p className="text-sm text-ds-muted">
              No active kill switches. System accepting actions.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Input
              placeholder="Reason for org-wide stop"
              value={switchReason}
              onChange={(e) => setSwitchReason(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button variant="danger" onClick={() => void engageOrgStop()}>
              Engage Org Stop
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">
            Active policy rules (v{controls?.policy.version ?? 1})
          </h2>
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
              Save policy &amp; write receipt
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold tracking-tight text-ds-foreground">
            Agent API keys (cannot approve actions)
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Key name"
              placeholder="Key name (e.g. Vercel Eve CX)"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="min-w-[12rem] flex-1"
            />
            <Input
              aria-label="Agent ID"
              placeholder="Agent ID (e.g. agt_eve_cx)"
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
              <option value="dev">dev (al_dev_)</option>
              <option value="live">live (al_live_)</option>
            </select>
            <Button variant="primary" size="sm" onClick={() => void mintKey()}>
              Create key
            </Button>
          </div>
          {mintedKey ? (
            <div className="rounded-md border border-ds-accent/40 bg-ds-subtle p-3 text-xs break-all">
              Copy now (shown once): <code className="aui-mono font-semibold">{mintedKey}</code>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5 text-xs text-ds-muted">
            {(controls?.apiKeys ?? []).map((k) => (
              <div
                key={k.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-ds-line py-2"
              >
                <span className="min-w-0 break-all">
                  <strong className="text-ds-foreground">{k.name}</strong> ({k.agentId})
                </span>
                <div className="flex items-center gap-2">
                  <span className="aui-mono">{k.prefix}…</span>
                  {k.revokedAt ? (
                    <Badge tone="neutral">Revoked</Badge>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => void revokeKey(k.id)}>
                      Revoke
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
