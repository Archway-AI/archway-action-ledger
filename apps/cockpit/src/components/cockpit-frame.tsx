"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Lock, Loader, TriangleAlert } from "lucide-react";
import { ApiError } from "../lib/api";
import { useWriteLock } from "../lib/use-write-lock";
import { failure, type MeResponse } from "../lib/api";
import {
  agentName,
  attention,
  mayManage,
  requestLeave,
  Workspace,
  LoadFailure,
  Load,
  RefreshNotice,
  Notice,
  queue,
  useResource,
  matches,
} from "./workspace";
import { ListFilter } from "./list-filter";
import { records } from "./search";
import { ToastProvider } from "@archwayai/ui/ui";
import { PageActions, AppFrame, type FrameAction, type FrameNavItem } from "@archwayai/ui/frame";
import { FilterChips, Button, EmptyState, LonePage } from "@archwayai/ui/ui";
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

/** The shared Archway menu around every page. Action Ledger signs people in itself, so Console is "none". */
export function CockpitFrame({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const lock = useWriteLock();
  const [user, setUser] = useState<MeResponse["user"]>();
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [attempt, retry] = useState(0);
  const [theme, setTheme] = useState<Theme>("auto");
  const [systemDark, setSystemDark] = useState(false);
  const mode = theme === "auto" ? (systemDark ? "dark" : "light") : theme;

  useEffect(() => {
    const stored = window.sessionStorage.getItem("al_ds_mode_manual");
    if (stored === "dark" || stored === "light") setTheme(stored);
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
    let active = true;
    const timer = setTimeout(() => {
      if (active && !userLabel)
        setSessionError("Checking your account is taking longer than expected.");
    }, 5000);
    void cockpitApi
      .me()
      .then((res) => {
        if (!active) return;
        setSessionError("");
        setUser(res.user);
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
      .catch((e) => {
        if (!active) return;
        setSessionError(
          e instanceof ApiError && e.status === 401 ? "" : failure(e, "load your account"),
        );
        setSignedOut(true);
        setUserLabel(null);
        setOrgs([]);
        setSelectedOrgId(null);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [pathname, attempt]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const restore = () => {
      const current = resolveSelectedOrgId(orgs, {
        queryOrg: readUrlOrgParam(),
        storedOrg: readStoredOrgId(),
      });
      setSelectedOrgId(current);
      writeStoredOrgId(current);
    };
    window.addEventListener("popstate", restore);
    const onOrgChange = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail.length > 0) {
        setSelectedOrgId(detail);
      }
    };
    window.addEventListener(ORG_CHANGE_EVENT, onOrgChange);
    return () => {
      window.removeEventListener(ORG_CHANGE_EVENT, onOrgChange);
      window.removeEventListener("popstate", restore);
    };
  }, [orgs]);

  function onSelectOrg(nextOrgId: string) {
    requestLeave(() => {
      setSelectedOrgId(nextOrgId);
      notifyOrgChanged(nextOrgId);
      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        params.set("org", nextOrgId);
        for (const k of ["action", "receipt", "agent", "rule", "new", "pause"]) params.delete(k);
        const qs = params.toString();
        const target = `${pathname}${qs ? `?${qs}` : ""}`;
        window.history.replaceState(null, "", target);
        router.replace(target);
      }
    });
  }

  function changeTheme(next: Theme) {
    setTheme(next);
    window.sessionStorage.setItem("al_ds_mode_manual", next);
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
    setSignedOut(true);
    setUserLabel(null);
    setOrgs([]);
    setSelectedOrgId(null);
    writeStoredOrgId(null);
    router.push("/sign-in");
  }

  const modeSwitch: FrameAction = {
    label: mode === "light" ? "Use dark mode" : "Use light mode",
    onSelect: () => changeTheme(mode === "light" ? "dark" : "light"),
  };

  const org = orgs.find((o) => o.id === selectedOrgId);
  if (pathname === "/sign-in")
    return (
      <LonePage>
        {children}
        <Button variant="ghost" size="sm" onClick={modeSwitch.onSelect}>
          {modeSwitch.label}
        </Button>
      </LonePage>
    );
  return (
    <OrganizationFrame
      key={JSON.stringify([user?.userId, org?.id])}
      theme={{ value: theme, onChange: changeTheme }}
      signedOut={signedOut || !!sessionError}
      {...{ org, orgs, pathname, user, userLabel, onSelectOrg, onSignOut }}
    >
      {signOutError && (
        <Notice>
          <strong className="mr-1 text-ds-foreground">Could not sign out</strong>{" "}
          <span className="text-ds-muted">Try again from the account menu.</span>
        </Notice>
      )}
      {signedOut && !sessionError ? (
        <EmptyState
          icon={<Lock />}
          title="Sign in to Action Ledger"
          description="Sign in to see your organization’s requests."
          primaryLabel="Sign in"
          primaryHref="/sign-in"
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
          secondaryHref="/sign-in"
        />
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
function OrganizationFrame({
  org,
  orgs,
  pathname,
  user,
  userLabel,
  signedOut,
  theme,
  onSelectOrg,
  onSignOut,
  children,
}: {
  org: OrgSummary | undefined;
  orgs: OrgSummary[];
  pathname: string;
  user: MeResponse["user"] | undefined;
  userLabel: string | null;
  signedOut: boolean;
  theme: { value: Theme; onChange: (next: Theme) => void };
  onSelectOrg: (id: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const selectedOrgId = org?.id ?? null;
  const controls = useResource(
    useCallback(
      () => (selectedOrgId ? cockpitApi.getControls(selectedOrgId) : undefined),
      [selectedOrgId],
    ),
  );
  const requests = useResource(
    useCallback(() => (selectedOrgId ? queue(selectedOrgId) : undefined), [selectedOrgId]),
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
  const count = attention(requests.data);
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
      {...(org
        ? {
            organizationName: org.name || org.slug,
            search: {
              label: "Search Action Ledger",
              onSearchApp: async (q: string) => {
                const open = (href: string) =>
                  requestLeave(() => router.push(withOrgParam(href, org.id)));
                const result = (group: string, p: { href: string; label: string }) => ({
                  group,
                  id: p.href + p.label,
                  label: p.label,
                  onSelect: () => open(p.href),
                });
                const tasks = [
                  { href: "/requests", label: "Review approvals" },
                  { href: "/ledger", label: "Check receipts" },
                  ...(mayManage(org)
                    ? [
                        { href: "/stops", label: "Pause all agents" },
                        { href: "/agents?new=1", label: "Create key" },
                      ]
                    : []),
                ]
                  .filter((p) => matches(q, p.label))
                  .map((p) => result("Do", p));
                if (!q.trim()) return [...recent.map((p) => result("Recent", p)), ...tasks];
                return [
                  ...PAGES.filter((p) => matches(q, p.label)).map((p) => result("Pages", p)),
                  ...tasks,
                  ...(await records(org.id, q, open, controls.data, requests.data?.actions)),
                ];
              },
            },
          }
        : {})}
      nav={{
        kind: "menu",
        currentId: page.id,
        ...(org && (page === GENERAL || page === EXPORT)
          ? { back: { label: "Action Ledger", href: withOrgParam("/requests", org.id) } }
          : userLabel
            ? { settings: { ...link(GENERAL), label: "Action Ledger settings" } }
            : {}),
        groups: !userLabel
          ? []
          : page === GENERAL || page === EXPORT
            ? [{ items: [GENERAL, EXPORT].map(link) }]
            : [
                {
                  items: [
                    typeof count === "string"
                      ? { ...APPROVALS, count: 500, countAtLeast: true }
                      : {
                          ...APPROVALS,
                          count,
                          countLoading:
                            !!org &&
                            count === undefined &&
                            (!requests.error || requests.issue === "slow"),
                        },
                    ACTIVITY,
                    RECEIPTS,
                    BRIEF,
                  ].map(link),
                },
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
                ...orgs
                  .filter((o) => o.id !== org?.id)
                  .map((o) => ({
                    label: "Switch to " + o.name + " · " + o.slug,
                    onSelect: () => onSelectOrg(o.id),
                  })),
                { label: "Sign out", onSelect: () => requestLeave(() => void onSignOut()) },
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
              <LoadFailure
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
                <RefreshNotice
                  resource={controls}
                  title="Could not refresh controls"
                  detail="Showing the last loaded stop switches."
                />
              ) : (
                <Load resource={controls} />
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
                  {sw.scope === "org"
                    ? "All agents are paused."
                    : sw.scope === "agent" && sw.target
                      ? agentName(sw.target, requests.data?.actions ?? [])
                      : sw.target}
                  {sw.scope === "org" ? " " : " paused · "}“{sw.reason}”
                </span>
                <Link
                  className="shrink-0 rounded-md border border-ds-line px-3 py-1.5 text-[0.8125rem] font-medium"
                  href={withOrgParam("/stops", org.id)}
                >
                  Stop switches
                </Link>
              </p>
            ))}
            {remaining > 0 && (
              <Link
                className="block text-[0.8125rem] text-ds-muted underline"
                href={withOrgParam("/stops", org.id)}
              >
                {remaining} more {remaining === 1 ? "stop" : "stops"}
              </Link>
            )}
          </>
        )}
        {org ? (
          <ToastProvider>
            <Workspace.Provider value={{ org, controls, requests, user }}>
              <OrganizationPage org={org}>{children}</OrganizationPage>
            </Workspace.Provider>
          </ToastProvider>
        ) : userLabel || signedOut ? (
          children
        ) : (
          <EmptyState
            role="status"
            icon={<Loader />}
            title="Loading account"
            description="Checking your Action Ledger session."
          />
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
