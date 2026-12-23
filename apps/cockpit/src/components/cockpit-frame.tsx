"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArchwayMark } from "@archwayai/ui/brand";
import { AppFrame, type FrameAction, type FrameNavItem } from "@archwayai/ui/frame";
import { Button } from "@archwayai/ui/ui";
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

const PAGES = [
  { id: "requests", href: "/requests", label: "Approvals", icon: "check" },
  { id: "activity", href: "/activity", label: "Activity", icon: "clock" },
  { id: "ledger", href: "/ledger", label: "Receipts", icon: "receipt" },
  { id: "brief", href: "/brief", label: "Brief", icon: "chart" },
  { id: "controls", href: "/controls", label: "Controls", icon: "gear" },
] as const satisfies readonly FrameNavItem[];

const [APPROVALS, ACTIVITY, RECEIPTS, BRIEF, CONTROLS] = PAGES;

function FrameLink({ href, ...rest }: ComponentProps<"a"> & { readonly href: string }) {
  return <Link {...rest} href={href} />;
}

/** The shared Archway menu around every page. Action Ledger signs people in itself, so Console is "none". */
export function CockpitFrame({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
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
        setSignedOut(false);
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
        setSignedOut(true);
        setUserLabel(null);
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
    setOrgs([]);
    setSelectedOrgId(null);
    writeStoredOrgId(null);
    router.push("/sign-in");
  }

  const modeSwitch: FrameAction = {
    label: mode === "light" ? "Use dark mode" : "Use light mode",
    onSelect: toggleMode,
  };

  if (pathname === "/sign-in") {
    return (
      <main className="mx-auto flex min-h-screen max-w-5xl flex-col items-center px-4 py-12">
        <ArchwayMark size={28} />
        <div className="w-full">{children}</div>
        <Button type="button" variant="ghost" size="sm" onClick={toggleMode}>
          {modeSwitch.label}
        </Button>
      </main>
    );
  }

  const page = PAGES.find((item) => item.href === pathname) ?? APPROVALS;
  const link = (item: FrameNavItem): FrameNavItem => ({
    ...item,
    href: withOrgParam(item.href, selectedOrgId),
  });

  return (
    <AppFrame
      appSlug="action-ledger"
      appName="Action Ledger"
      console="none"
      title={page.label}
      nav={{
        kind: "menu",
        currentId: page.id,
        groups: [
          { items: [APPROVALS, ACTIVITY, RECEIPTS, BRIEF].map(link) },
          { items: [link(CONTROLS)] },
        ],
      }}
      {...(userLabel
        ? {
            account: {
              name: userLabel,
              items: [modeSwitch, { label: "Sign out", onSelect: () => void onSignOut() }],
            },
          }
        : {})}
      {...(signedOut
        ? { actions: { secondary: [modeSwitch, { label: "Sign in", href: "/sign-in" }] } }
        : {})}
      LinkComponent={FrameLink}
    >
      <div className="min-w-0 space-y-6">
        {orgs.length > 1 && selectedOrgId ? (
          <label className="flex items-center gap-2 text-sm text-ds-muted">
            Organization
            <select
              aria-label="Organization"
              value={selectedOrgId}
              onChange={(e) => onSelectOrg(e.target.value)}
              className="h-9 min-w-0 max-w-[14rem] rounded-md border border-ds-line bg-ds-card px-2.5 text-sm font-medium text-ds-foreground focus:outline-2 focus:outline-offset-2 focus:outline-ds-foreground"
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name || o.slug}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {children}
      </div>
    </AppFrame>
  );
}
