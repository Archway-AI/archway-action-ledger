"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArchwayMark } from "@archwayai/ui/brand";
import { cockpitApi } from "../lib/api";
import {
  notifyOrgChanged,
  ORG_CHANGE_EVENT,
  readStoredOrgId,
  readUrlOrgParam,
  resolveSelectedOrgId,
  withOrgParam,
  writeStoredOrgId,
  type OrgSummary,
} from "../lib/org-selection";

const LINKS = [
  { href: "/requests", label: "Needs you" },
  { href: "/activity", label: "Activity" },
  { href: "/ledger", label: "Receipts" },
  { href: "/brief", label: "Brief" },
  { href: "/controls", label: "Controls" },
] as const;

export function CockpitNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [mode, setMode] = useState<"light" | "dark">("light");

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const applySystem = (isDark: boolean) => {
      if (window.sessionStorage.getItem("al_ds_mode_manual")) return;
      const next = isDark ? "dark" : "light";
      setMode(next);
      document.documentElement.dataset.dsMode = next;
    };
    const stored = window.sessionStorage.getItem("al_ds_mode_manual");
    if (stored === "dark" || stored === "light") {
      setMode(stored);
      document.documentElement.dataset.dsMode = stored;
    } else {
      applySystem(mq.matches);
    }
    const listener = (ev: MediaQueryListEvent) => applySystem(ev.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  useEffect(() => {
    let active = true;
    void cockpitApi
      .me()
      .then((res) => {
        if (!active) return;
        setUserLabel(res.user.name || res.user.email);
        setUserEmail(res.user.email);
        setOrgs(res.orgs);
        const resolved = resolveSelectedOrgId(res.orgs, {
          queryOrg: readUrlOrgParam(),
          storedOrg: readStoredOrgId(),
        });
        setSelectedOrgId(resolved);
        writeStoredOrgId(resolved);
      })
      .catch(() => {
        if (!active) return;
        setUserLabel(null);
        setUserEmail(null);
        setOrgs([]);
        setSelectedOrgId(null);
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOrgChange = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail.length > 0) {
        setSelectedOrgId(detail);
      }
    };
    window.addEventListener(ORG_CHANGE_EVENT, onOrgChange);
    return () => window.removeEventListener(ORG_CHANGE_EVENT, onOrgChange);
  }, []);

  function onSelectOrg(nextOrgId: string) {
    setSelectedOrgId(nextOrgId);
    notifyOrgChanged(nextOrgId);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("org", nextOrgId);
      params.delete("action");
      const qs = params.toString();
      const target = `${pathname}${qs ? `?${qs}` : ""}`;
      window.history.replaceState(null, "", target);
      router.replace(target);
    }
  }

  function toggleMode() {
    const next = mode === "light" ? "dark" : "light";
    setMode(next);
    document.documentElement.dataset.dsMode = next;
    window.sessionStorage.setItem("al_ds_mode_manual", next);
  }

  async function onSignOut() {
    try {
      await cockpitApi.signOut();
    } catch {}
    setUserLabel(null);
    setUserEmail(null);
    setOrgs([]);
    setSelectedOrgId(null);
    writeStoredOrgId(null);
    router.push("/sign-in");
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-ds-line pb-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={withOrgParam("/requests", selectedOrgId)}
          className="flex items-center gap-2.5 text-ds-foreground"
        >
          <ArchwayMark size={22} />
          <span className="text-base font-semibold tracking-tight">Action Ledger</span>
        </Link>
        {orgs.length > 1 && selectedOrgId ? (
          <select
            aria-label="Organization"
            value={selectedOrgId}
            onChange={(e) => onSelectOrg(e.target.value)}
            className="h-8 max-w-[14rem] rounded-md border border-ds-line bg-ds-card px-2.5 text-xs font-medium text-ds-foreground focus:outline-2 focus:outline-offset-2 focus:outline-ds-foreground"
          >
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name || o.slug}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <nav aria-label="Primary" className="flex flex-wrap items-center gap-1">
        {LINKS.map((item) => {
          const active = pathname === item.href || (pathname === "/" && item.href === "/requests");
          return (
            <Link
              key={item.href}
              href={withOrgParam(item.href, selectedOrgId)}
              aria-current={active ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                active
                  ? "bg-ds-foreground text-ds-card"
                  : "text-ds-muted hover:bg-ds-subtle hover:text-ds-foreground"
              }`}
            >
              {item.label}
            </Link>
          );
        })}
        <span aria-hidden="true" className="mx-1.5 hidden h-4 w-px bg-ds-line sm:inline-block" />
        <button
          type="button"
          onClick={toggleMode}
          aria-label={mode === "light" ? "Switch to dark mode" : "Switch to light mode"}
          className="rounded-md px-2.5 py-1.5 text-xs font-medium text-ds-muted transition-colors hover:bg-ds-subtle hover:text-ds-foreground"
        >
          {mode === "light" ? "Dark" : "Light"}
        </button>
        {userLabel ? (
          <div className="flex items-center gap-1.5 pl-1">
            <span
              className="hidden text-xs font-medium text-ds-muted sm:inline"
              data-session-state="signed-in"
              title={userEmail ?? undefined}
            >
              {userLabel}
            </span>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-ds-muted transition-colors hover:bg-ds-subtle hover:text-ds-foreground"
            >
              Sign out
            </button>
          </div>
        ) : (
          <Link
            href="/sign-in"
            aria-current={pathname === "/sign-in" ? "page" : undefined}
            className="ml-1 rounded-md border border-ds-line px-3 py-1.5 text-sm font-medium text-ds-muted transition-colors hover:bg-ds-subtle hover:text-ds-foreground"
          >
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}
