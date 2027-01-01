"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Lock, TriangleAlert } from "lucide-react";
import { useWriteLock } from "../lib/use-write-lock";
import { ApiError, cockpitApi, failure, type MeResponse } from "../lib/api";
import * as workspace from "./workspace";
import { ListFilter } from "./list-filter";
import { records } from "./search";
import { PageActions, AppFrame, type FrameNavItem } from "@archwayai/ui/frame";
import { FilterChips, Button, EmptyState, LonePage, ToastProvider } from "@archwayai/ui/ui";
import * as selection from "../lib/org-selection";
import type { OrgSummary } from "../lib/org-selection";

type Theme = "light" | "dark" | "auto";

const PAGES = [
  { id: "requests", href: "/requests", label: "Approvals", icon: "check" },
  { id: "activity", href: "/activity", label: "Activity", icon: "clock" },
  { id: "ledger", href: "/ledger", label: "Receipts", icon: "receipt" },
  { id: "brief", href: "/brief", label: "Brief", icon: "chart" },
  { id: "rules", href: "/rules", label: "Rules", icon: "pencil" },
  { id: "stops", href: "/stops", label: "Stop switches", icon: "lock" },
  { id: "agents", href: "/agents", label: "Agents and keys", icon: "people" },
  { id: "settings", href: "/settings", label: "General", icon: "gear" },
  { id: "export", href: "/settings/export", label: "Keep and export", icon: "page" },
] as const satisfies readonly FrameNavItem[];

const [APPROVALS, ACTIVITY, RECEIPTS, BRIEF, RULES, STOPS, AGENTS, GENERAL, EXPORT] = PAGES;

export function CockpitFrame({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const lock = useWriteLock();
  const params = useSearchParams();
  const { page, choice, signInHref } = selection.entryPaths(params, pathname);
  const returnTo = pathname === "/sign-in" && !params.get("error")?.trim() ? page + choice : null;
  const [loginIssue, setLoginIssue] = useState<string>();
  const [account, setAccount] = useState<MeResponse | null>();
  const user = account?.user;
  const orgs = account?.orgs ?? [];
  const labels = selection.membershipLabels(orgs);
  const userLabel = user?.name || user?.email || null;
  const [storedOrg, setStoredOrg] = useState<string | null>(selection.readStoredOrgId);
  const selectedOrgId = selection.resolveSelectedOrgId(orgs, {
    queryOrg: params.get("org"),
    storedOrg,
    choose: !!choice,
  });
  const [signOutError, setSignOutError] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [attempt, retry] = useState(0);
  const [theme, setTheme] = useState<Theme>("auto");
  const [systemDark, setSystemDark] = useState(false);
  const mode = theme === "auto" ? (systemDark ? "dark" : "light") : theme;

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem("al_ds_mode_manual");
      if (stored === "dark" || stored === "light") setTheme(stored);
    } catch {}
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.dsMode = mode;
  }, [mode]);

  useEffect(() => {
    setLoginIssue(undefined);
    if (pathname === "/sign-in") {
      setAccount(undefined);
      setSessionError("");
      if (!returnTo) return;
    }
    let active = true;
    const timer = setTimeout(() => {
      if (!active || (userLabel && !returnTo)) return;
      const message = "Checking your account is taking longer than expected.";
      if (returnTo) {
        active = false;
        setLoginIssue(message);
      } else setSessionError(message);
    }, 5000);
    void cockpitApi
      .me()
      .then((res) => {
        if (!active) return;
        if (returnTo) return router.replace(returnTo);
        setSessionError("");
        setAccount(res);
      })
      .catch((e) => {
        if (!active) return;
        const message =
          e instanceof ApiError && e.status === 401 ? "" : failure(e, "load your account");
        if (returnTo) return setLoginIssue(message);
        setSessionError(message);
        setAccount(null);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [pathname, attempt, returnTo, router]);

  useEffect(() => {
    if (!selectedOrgId) return;
    setStoredOrg(selectedOrgId);
    selection.notifyOrgChanged(selectedOrgId);
  }, [selectedOrgId]);

  useEffect(() => {
    const restore = (e: Event) => setStoredOrg((e as CustomEvent<string>).detail);
    window.addEventListener(selection.ORG_CHANGE_EVENT, restore);
    return () => window.removeEventListener(selection.ORG_CHANGE_EVENT, restore);
  }, []);

  function onSelectOrg(nextOrgId: string) {
    workspace.requestLeave(() => {
      if (choice) return router.replace(selection.withOrgParam(page, nextOrgId));
      const next = new URLSearchParams(window.location.search);
      next.set("org", nextOrgId);
      for (const k of ["action", "receipt", "agent", "rule", "new", "pause"]) next.delete(k);
      router.replace(`${pathname}?${next}`);
    });
  }

  function changeTheme(next: Theme) {
    setTheme(next);
    try {
      window.sessionStorage.setItem("al_ds_mode_manual", next);
    } catch {}
  }

  async function onSignOut() {
    if (!lock.acquire()) return;
    try {
      setSignOutError(false);
      await cockpitApi.signOut();
    } catch {
      setSignOutError(true);
      return;
    } finally {
      lock.release();
    }
    setAccount(null);
    setStoredOrg(null);
    selection.writeStoredOrgId(null);
    router.push(signInHref);
  }

  const nextMode = mode === "light" ? "dark" : "light";
  const org = orgs.find((o) => o.id === selectedOrgId);
  if (pathname === "/sign-in")
    return (
      <LonePage>
        {returnTo && loginIssue && <p role="alert">{loginIssue}</p>}
        {returnTo && loginIssue === undefined ? <p role="status">Loading account</p> : children}
        <Button variant="ghost" size="sm" onClick={() => changeTheme(nextMode)}>
          Use {nextMode} mode
        </Button>
      </LonePage>
    );
  return (
    <OrganizationFrame
      key={JSON.stringify([user?.userId, org?.id])}
      theme={{ value: theme, onChange: changeTheme }}
      signedOut={account === null || !!sessionError}
      {...{ org, orgs, labels, pathname, user, userLabel, onSelectOrg, onSignOut }}
    >
      {signOutError && (
        <workspace.Notice>
          <strong className="mr-1 text-ds-foreground">Could not sign out</strong>{" "}
          <span className="text-ds-muted">Try again from the account menu.</span>
        </workspace.Notice>
      )}
      {account === null && !sessionError ? (
        <EmptyState
          icon={<Lock />}
          title="Sign in to Action Ledger"
          description="Sign in to continue."
          primaryLabel="Sign in"
          primaryHref={signInHref}
        />
      ) : sessionError ? (
        <EmptyState
          role="alert"
          icon={<Lock />}
          title="Could not load your account"
          description={sessionError.replace(
            /^Could not load your account\. (?=Check your connection and try again\.$)/,
            "",
          )}
          primaryLabel="Try again"
          onPrimary={() => retry((v) => v + 1)}
          secondaryLabel="Sign in"
          secondaryHref={signInHref}
        />
      ) : choice && orgs.length ? (
        <EmptyState
          icon={<Lock />}
          className="gap-2"
          title="Choose an organization"
          description="Select an organization to continue."
        >
          {orgs.map((o) => (
            <Button
              key={o.id}
              variant="secondary"
              className="h-auto min-h-10 min-w-0 max-w-full whitespace-normal"
              onClick={() => onSelectOrg(o.id)}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{labels(o).option}</span>
            </Button>
          ))}
        </EmptyState>
      ) : userLabel && !org ? (
        <EmptyState
          icon={<Lock />}
          title="You do not have access to Action Ledger"
          description="Ask an administrator to add you to an organization."
        />
      ) : (
        children
      )}
    </OrganizationFrame>
  );
}
function OrganizationFrame(props: {
  org: OrgSummary | undefined;
  orgs: OrgSummary[];
  labels: ReturnType<typeof selection.membershipLabels>;
  pathname: string;
  user: MeResponse["user"] | undefined;
  userLabel: string | null;
  signedOut: boolean;
  theme: { value: Theme; onChange: (next: Theme) => void };
  onSelectOrg: (id: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const { org, orgs, labels, onSelectOrg } = props;
  const { pathname, user, userLabel, signedOut, theme, onSignOut, children } = props;
  const router = useRouter();
  const orgId = org?.id ?? null;
  const controls = workspace.useResource(
    useCallback(() => (orgId ? cockpitApi.getControls(orgId) : undefined), [orgId]),
  );
  const requests = workspace.useResource(
    useCallback(() => (orgId ? workspace.queue(orgId) : undefined), [orgId]),
  );
  useEffect(() => {
    if (!org) return;
    const update = () => {
      if (document.visibilityState === "visible") {
        void controls.refresh();
        void requests.refresh();
      }
    };
    const timer = setInterval(update, 15000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [org, controls.refresh, requests.refresh]);
  const count = workspace.attention(requests.data);
  const countLoading = count === undefined && (!requests.error || requests.issue === "slow");
  const approvals =
    typeof count === "string"
      ? { ...APPROVALS, count: 500, countAtLeast: true }
      : { ...APPROVALS, count, countLoading };
  const page = PAGES.find((item) => item.href === pathname) ?? APPROVALS;
  const stops = page === STOPS ? [] : (controls.data?.activeSwitches ?? []);
  // Controls arrive newest first. Always keep an organization pause visible.
  const notices = stops.slice(0, 2);
  const globalStop = stops.find((stop) => stop.scope === "org");
  if (globalStop && !notices.includes(globalStop)) notices[1] = globalStop;
  const remaining = stops.length - notices.length;
  const controlPage = page === RULES || page === STOPS || page === AGENTS;
  const [recent, setRecent] = useState<(typeof PAGES)[number][]>([]);
  useEffect(() => {
    if (org && page.href === pathname)
      setRecent((pages) => [page, ...pages.filter((p) => p !== page)].slice(0, 5));
  }, [org?.id, page, pathname]);
  if (!org && !userLabel) {
    const loading = <p role="status">Loading account. Checking your Action Ledger session.</p>;
    return (
      <LonePage>
        <h1 className="sr-only">{page.label}</h1>
        {signedOut ? children : loading}
      </LonePage>
    );
  }
  const link = (item: FrameNavItem): FrameNavItem => ({
    ...item,
    href: selection.withOrgParam(item.href, orgId),
  });

  const otherOrgs = orgs
    .filter((o) => o.id !== org?.id)
    .map((o) => ({
      id: o.id,
      group: "Organizations",
      label: "Switch to " + labels(o).option,
      onSelect: () => onSelectOrg(o.id),
    }));
  const canSwitch = userLabel && !signedOut && otherOrgs.length > 0;

  return (
    <AppFrame
      appSlug="action-ledger"
      appName="Action Ledger"
      console="none"
      title={page.label}
      {...(org
        ? {
            organizationName: labels(org).title,
            search: {
              label: "Search Action Ledger",
              onSearchApp: async (q: string) => {
                if (canSwitch && /^(switch|change)\s+org(anization)?$/i.test(q.trim()))
                  return otherOrgs;
                const open = (href: string) =>
                  workspace.requestLeave(() => router.push(selection.withOrgParam(href, org.id)));
                const links = (group: string, items: readonly { href: string; label: string }[]) =>
                  items
                    .filter((p) => workspace.matches(q, p.label))
                    .map(({ href, label }) => ({
                      group,
                      id: href + label,
                      label,
                      onSelect: () => open(href),
                    }));
                const tasks = [
                  { href: "/requests", label: "Review approvals" },
                  { href: "/ledger", label: "Check receipts" },
                ];
                if (workspace.mayManage(org))
                  tasks.push(
                    { href: "/stops", label: "Pause all agents" },
                    { href: "/agents?new=1", label: "Create key" },
                  );
                const shortcuts = links("Do", tasks);
                if (!q.trim()) return [...links("Recent", recent), ...shortcuts];
                const current = controls.error ? undefined : controls.data;
                const queue = requests.error ? undefined : requests.data?.actions;
                return [
                  ...links("Pages", PAGES),
                  ...shortcuts,
                  ...(await records(org.id, q, open, current, queue)),
                ];
              },
            },
          }
        : {})}
      nav={{
        kind: "menu",
        currentId: page.id,
        ...(org && (page === GENERAL || page === EXPORT)
          ? { back: { label: "Action Ledger", href: selection.withOrgParam("/requests", org.id) } }
          : org
            ? { settings: { ...link(GENERAL), label: "Action Ledger settings" } }
            : {}),
        groups: !org
          ? []
          : page === GENERAL || page === EXPORT
            ? [{ items: [GENERAL, EXPORT].map(link) }]
            : [
                { items: [approvals, ACTIVITY, RECEIPTS, BRIEF].map(link) },
                { label: "Control", items: [RULES, STOPS, AGENTS].map(link) },
              ],
      }}
      {...(userLabel
        ? {
            account: {
              name: userLabel,
              theme,
              ...(user?.email ? { email: user.email } : {}),
              items: [
                ...otherOrgs,
                {
                  label: "Sign out",
                  onSelect: () => workspace.requestLeave(() => void onSignOut()),
                },
              ],
            },
          }
        : {})}
      LinkComponent={Link}
    >
      <div className="min-w-0 space-y-6">
        {org && (
          <>
            {!controls.data && controls.error && controlPage ? (
              <workspace.LoadFailure
                resource={
                  page === STOPS && controls.issue === "offline"
                    ? {
                        ...controls,
                        error: "Stop switches are unavailable. Try again to see current stops.",
                      }
                    : controls
                }
                title={"Could not load " + (page === STOPS ? "controls" : page.label)}
              />
            ) : (
              (controlPage || (controls.error && (page === GENERAL || page === EXPORT))) &&
              (page === STOPS && controls.data && controls.error ? (
                <workspace.RefreshNotice
                  resource={controls}
                  title="Could not refresh controls"
                  detail="Showing the last loaded stop switches."
                />
              ) : (
                <workspace.Load resource={controls} />
              ))
            )}
            {notices.map((sw) => (
              <p
                className="pause-notice flex items-center justify-between gap-2 rounded-lg border border-ds-edge p-3"
                key={sw.id}
                role="alert"
              >
                <TriangleAlert size={16} className="text-ds-foreground" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {controls.error && "At last check · "}
                  {sw.scope === "org"
                    ? "All agents are paused."
                    : sw.scope === "agent" && sw.target
                      ? workspace.agentName(sw.target, requests.data?.actions ?? [])
                      : sw.target}
                  {sw.scope === "org" ? " " : " paused · "}“{sw.reason}”
                </span>
                <Link
                  className="shrink-0 rounded-md border border-ds-line px-3 py-1.5 text-[0.8125rem] font-medium"
                  href={selection.withOrgParam("/stops", org.id)}
                >
                  Stop switches
                </Link>
              </p>
            ))}
            {remaining > 0 && (
              <Link
                className="block text-[0.8125rem] text-ds-muted underline"
                href={selection.withOrgParam("/stops", org.id)}
              >
                {remaining} more {remaining === 1 ? "stop" : "stops"}
              </Link>
            )}
          </>
        )}
        {org ? (
          <ToastProvider>
            <workspace.Workspace.Provider
              value={{ org, orgLabel: labels(org).title, controls, requests, user }}
            >
              <OrganizationPage org={org}>{children}</OrganizationPage>
            </workspace.Workspace.Provider>
          </ToastProvider>
        ) : (
          children
        )}
      </div>
    </AppFrame>
  );
}

// Receipt numbers are scoped to an organization. Never resolve a foreign link against the fallback membership.
export function OrganizationPage({ org, children }: { org: OrgSummary; children: ReactNode }) {
  const requested = useSearchParams().get("org")?.trim();
  const ledger = usePathname() === "/ledger";
  if (requested && requested !== org.id && requested !== org.slug) {
    return (
      <>
        {ledger && (
          <>
            <PageActions>
              <Button disabled>Export</Button>
            </PageActions>
            <fieldset disabled>
              <ListFilter
                label="Search receipts"
                query=""
                onSearch={() => {}}
                menu={{ label: "Who acted", value: "", onValueChange: () => {}, options: [] }}
              >
                <FilterChips
                  label="What happened"
                  value="All"
                  onValueChange={() => {}}
                  options={["All", "Proposed", "Completed", "Blocked"].map((label) => ({
                    label,
                    value: label,
                  }))}
                />
              </ListFilter>
            </fieldset>
          </>
        )}
        <EmptyState
          icon={<Lock />}
          title="Organization unavailable"
          description="Choose a page from the menu to continue in your current organization."
        />
      </>
    );
  }
  return children;
}
