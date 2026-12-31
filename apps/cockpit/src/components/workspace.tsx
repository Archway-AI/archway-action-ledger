"use client";
import * as UI from "@archwayai/ui/ui";
import { agentResult, violationLabel } from "../lib/format";
import { TriangleAlert } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { usePhoneLayout } from "./panel";
import { useWriteLock } from "../lib/use-write-lock";
import {
  ApiError,
  ConnectionError,
  failure,
  cockpitApi,
  type CockpitReceipt,
  type MeResponse,
  type CockpitAction,
  type ControlsResponse,
} from "../lib/api";
import type { OrgSummary } from "../lib/org-selection";

export async function queue(org: string) {
  const [pending, unknown, alerts] = await Promise.all([
    cockpitApi.listActions(org, { status: "pending_approval", limit: 500 }),
    cockpitApi.listActions(org, { status: "outcome_unknown", limit: 500 }),
    cockpitApi.listActions(org, { policyViolation: true, limit: 100 }),
  ]);
  const actions = [
    ...new Map(
      [...alerts.actions, ...unknown.actions, ...pending.actions].map((a) => [a.id, a]),
    ).values(),
  ];
  return {
    actions,
    pendingFull: pending.actions.length >= 500,
    unknownFull: unknown.actions.length >= 500,
    alertsFull: alerts.actions.length >= 100,
  };
}
export type Queue = Awaited<ReturnType<typeof queue>>;
export function attention(data?: Queue) {
  if (!data) return undefined;
  if (data.pendingFull || data.unknownFull) return "500+";
  return data.actions.filter(
    (a) => a.status === "pending_approval" || a.status === "outcome_unknown",
  ).length;
}
export function useResource<T>(load: () => Promise<T> | undefined, retain = false) {
  const [data, setData] = useState<T>();
  const [issue, setIssue] = useState<{
    kind: "offline" | "slow" | "missing" | "forbidden" | "failed";
    message: string;
  }>();
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    const timer = setTimeout(() => {
      if (id === seq.current)
        setIssue({ kind: "slow", message: "This is taking longer than expected." });
    }, 5000);
    try {
      const value = await load();
      if (id === seq.current) {
        setData(value);
        setIssue(undefined);
      }
    } catch (e) {
      if (id === seq.current)
        setIssue({
          kind:
            e instanceof ConnectionError
              ? "offline"
              : e instanceof ApiError && e.status === 404
                ? "missing"
                : e instanceof ApiError && e.status === 403
                  ? "forbidden"
                  : "failed",
          message: failure(e, "load this information"),
        });
    } finally {
      clearTimeout(timer);
    }
  }, [load]);
  useEffect(() => {
    setIssue(undefined);
    if (!retain) setData(undefined);
    void refresh();
    return () => {
      seq.current++;
    };
  }, [refresh, retain]);
  return { data, error: issue?.message ?? "", issue: issue?.kind, refresh };
}
export const Workspace = createContext<{
  user?: MeResponse["user"];
  org: OrgSummary;
  orgLabel: string;
  controls: ReturnType<typeof useResource<ControlsResponse>>;
  requests: ReturnType<typeof useResource<Queue>>;
} | null>(null);
export function useWorkspace() {
  return useContext(Workspace)!;
}
export function Notice({
  children,
  action,
  muted,
}: {
  children: ReactNode;
  action?: ReactNode;
  muted?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-ds-line bg-ds-rail px-4 py-3"
    >
      <TriangleAlert
        size={16}
        aria-hidden
        className={muted ? "shrink-0 text-ds-muted" : "shrink-0 text-ds-danger"}
      />
      <span className="max-sm:basis-[calc(100%-1.5rem)] [&_strong]:mr-1.5 min-w-0 flex-1 text-[0.8125rem] leading-[1.125rem] text-ds-muted [&_strong]:text-sm [&_strong]:font-medium [&_strong]:text-ds-foreground">
        {children}
      </span>
      {action}
    </div>
  );
}
// When both initial reads fail the same way, one retry must recover both.
export function usePageRead<T>(resource: ReturnType<typeof useResource<T>>) {
  const { controls } = useWorkspace();
  const shared =
    !controls.data &&
    !resource.data &&
    !!controls.error &&
    controls.error === resource.error &&
    controls.issue === resource.issue;
  return {
    notice: controls.error && !shared ? <Load resource={controls} /> : null,
    retry: () => {
      if (shared) void controls.refresh();
      return resource.refresh();
    },
  };
}

export function LoadFailure({
  resource,
  title,
  className,
}: {
  resource: Pick<ReturnType<typeof useResource>, "error" | "issue" | "refresh">;
  title: string;
  className?: string;
}) {
  return (
    <UI.EmptyState
      className={className}
      role="alert"
      icon={<TriangleAlert />}
      title={resource.issue === "slow" ? "Still loading" : title}
      description={resource.error.replace(
        /^Could not load this information\. (?=Check your connection and try again\.$)/,
        "",
      )}
      secondaryLabel="Try again"
      onSecondary={resource.refresh}
    />
  );
}

export function Success({ message }: { message: string }) {
  return message ? (
    <p role="status">
      <UI.Badge tone="ok">{message}</UI.Badge>
    </p>
  ) : null;
}

export function agentOptions(rows: CockpitAction[], actions: CockpitAction[]) {
  const ids = new Set(rows.map((a) => a.agentId));
  return [
    { value: "", label: "All agents" },
    ...Array.from(ids, (value) => ({ value, label: agentName(value, actions) })),
  ];
}

export function Load({
  resource,
}: {
  resource: { data: unknown; error: string; issue?: string | undefined; refresh: () => void };
}) {
  return resource.error ? (
    <Notice
      muted={resource.issue === "slow"}
      action={
        <UI.Button size="sm" onClick={resource.refresh}>
          Try again
        </UI.Button>
      }
    >
      {resource.error} {resource.data != null && "Showing the last successful read."}
    </Notice>
  ) : !resource.data ? (
    <UI.DataTable<string>
      label="Loading"
      state="loading"
      rows={[]}
      rowId={(id) => id}
      columns={["Item", "Details", "State"].map((heading) => ({
        id: heading,
        label: heading,
        cell: () => null,
      }))}
    />
  ) : null;
}
export function Confirm({
  title,
  children,
  label: confirmLabel,
  onCancel,
  onConfirm,
  busy,
  quietError = false,
  details,
  danger = false,
  blocked = false,
  error,
}: {
  title: string;
  children: ReactNode;
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
  quietError?: boolean;
  details?: ReactNode;
  danger?: boolean;
  blocked?: boolean;
  error: string;
}) {
  const [trigger] = useState(() => document.activeElement);
  return (
    <UI.Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onCancel();
      }}
    >
      <UI.DialogContent
        onCloseAutoFocus={(e) => {
          if (trigger instanceof HTMLElement && trigger.isConnected) {
            e.preventDefault();
            trigger.focus();
          }
        }}
      >
        <UI.DialogTitle>{title}</UI.DialogTitle>
        <UI.DialogDescription className="mt-2">{children}</UI.DialogDescription>
        {details}
        {error && (
          <p
            role="alert"
            className={quietError ? "block mt-2 text-[0.8125rem] text-ds-foreground!" : undefined}
          >
            {error}
          </p>
        )}
        <UI.DialogFooter>
          <UI.Button disabled={busy} onClick={onCancel}>
            Cancel
          </UI.Button>
          <UI.Button
            variant={danger ? "danger" : "primary"}
            disabled={busy || !!blocked}
            onClick={onConfirm}
          >
            {confirmLabel}
          </UI.Button>
        </UI.DialogFooter>
      </UI.DialogContent>
    </UI.Dialog>
  );
}
export function matches(q: string, ...fields: unknown[]) {
  return fields.join(" ").toLowerCase().includes(q.trim().toLowerCase());
}
export function agentLabel(
  a: Pick<CockpitAction, "agentId" | "agentName">,
  rows: readonly Pick<CockpitAction, "agentId" | "agentName">[],
) {
  if (!a.agentName) return a.agentId;
  return rows.some((b) => b.agentName === a.agentName && b.agentId !== a.agentId)
    ? a.agentName + " · " + a.agentId
    : a.agentName;
}
export function actorName(
  r: CockpitReceipt,
  user: MeResponse["user"] | undefined,
  actions: CockpitAction[],
) {
  if (r.actorType === "human" || r.actorType === "user")
    return (user?.userId === r.actorId && user.name) || "A person";
  if (r.actorType === "agent") return agentName(r.actorId, actions);
  return "System";
}
export function knownAgents(controls: ControlsResponse, actions: CockpitAction[]) {
  return [
    ...new Set([
      ...controls.apiKeys.map((k) => k.agentId),
      ...actions.map((a) => a.agentId),
      ...controls.activeSwitches.flatMap((s) =>
        s.scope === "agent" && s.target ? [s.target] : [],
      ),
    ]),
  ];
}
export function agentName(id: string, actions: CockpitAction[]) {
  const match = actions.find((a) => a.agentId === id && a.agentName);
  return match ? agentLabel(match, actions) : id;
}
export function date(iso: string) {
  if (!Number.isFinite(Date.parse(iso))) return "Not supplied";
  return new Date(iso)
    .toLocaleString("en-GB", {
      ...(new Date(iso).getFullYear() !== new Date().getFullYear()
        ? ({ year: "numeric" } as const)
        : {}),
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    })
    .replace(" ", "\u00a0");
}
export function words(s: string) {
  return s.replace(/[._-]+/g, " ").replace(/^./, (c) => c.toUpperCase());
}
export function violationBadge(outcome: unknown) {
  return (
    <span className="violation grid text-ds-foreground text-[0.8125rem] leading-[1.125rem] whitespace-normal">
      <UI.Badge tone="warn">{violationLabel}</UI.Badge>
      {outcome ? <span>{agentResult(outcome)}</span> : null}
    </span>
  );
}
export function label(a: CockpitAction) {
  return a.summary || words(a.action) + " · " + a.target;
}
export function useParam(name: string) {
  const value = useSearchParams().get(name) || "";
  return [
    value,
    (v: string) => {
      const url = new URL(location.href);
      url.hash = "";
      if (v) url.searchParams.set(name, v);
      else url.searchParams.delete(name);
      history.replaceState(null, "", url);
    },
  ] as const;
}
// Capture before the phone page hides the list and clamps the window scroll.
export function useRecordParam(name: "action" | "receipt" | "new") {
  const [value, set] = useParam(name);
  const phone = usePhoneLayout();
  const origin = useRef<{ button: HTMLButtonElement; top: number } | null>(null);
  const click = useRef<MouseEvent | null>(null);
  // Safari can activate a button without making it the active element.
  function remember(event: ReactMouseEvent) {
    if (value || (!phone && name !== "new")) return;
    click.current = event.nativeEvent;
  }
  function select(next: string) {
    // A link or hash change can open a record after an unrelated button click.
    if (!value && next) {
      const event = click.current;
      const button =
        event?.eventPhase && event.target instanceof Element && event.target.closest("button");
      origin.current = button ? { button, top: window.scrollY } : null;
      click.current = null;
    }
    set(next);
  }
  useLayoutEffect(() => {
    if (value || !origin.current) return;
    const { button, top } = origin.current;
    origin.current = null;
    if (!button.isConnected || document.querySelector('[aria-modal="true"]')) return;
    window.scrollTo(0, top);
    button.focus({ preventScroll: true });
  }, [value]);
  return [value, select, remember] as const;
}
export function mayManage(org: OrgSummary) {
  return org.role === "owner" || org.role === "admin";
}
function keyFailure(error: unknown) {
  // A gateway can answer 502 or 504 after the key was made.
  if (!(error instanceof ApiError) || error.status === 502 || error.status === 504)
    return "The key may have been created. Check the key list before trying again.";
  const detail = failure(error, "create key");
  if (error.status < 500) return detail;
  return detail.startsWith("Could not create key.") ? detail : "Could not create key. " + detail;
}
export function useMutation() {
  const lock = useWriteLock();
  const { controls } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function run(save: () => Promise<string>, operation = "change") {
    if (!lock.acquire()) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setMessage(await save());
      await controls.refresh();
    } catch (e) {
      if (
        operation === "release" &&
        e instanceof ApiError &&
        e.status === 404 &&
        e.code === "kill_switch_not_found"
      ) {
        setError("This stop could not be found. Refresh the active stops.");
      } else if (e instanceof SyntaxError && operation === "rule change") {
        setError(
          e.message === "Enter an array of rules."
            ? e.message
            : "Check the rules for invalid JSON and try again.",
        );
      } else if (e instanceof ApiError && e.status === 409) {
        setError(
          "Your " +
            operation +
            " did not count. " +
            (e.message || "The record changed. Check its current state."),
        );
      } else if ((operation === "pause" || operation === "release") && !(e instanceof ApiError)) {
        setError(
          "The " + operation + " may have taken effect. Check active stops before trying again.",
        );
      } else {
        setError(operation === "key creation" ? keyFailure(e) : failure(e, "save your changes"));
      }
      if (
        operation === "pause" ||
        operation === "release" ||
        (e instanceof ApiError && e.status === 409)
      )
        await controls.refresh();
    } finally {
      lock.release();
      setBusy(false);
    }
  }
  return { busy, error, message, run, setError };
}

// The frame, its search and panel portals can all initiate navigation.
const LEAVE = "cockpit:leave";
export function requestLeave(proceed: () => void) {
  if (window.dispatchEvent(new CustomEvent(LEAVE, { detail: proceed, cancelable: true })))
    proceed();
}
export function useGuard(dirty: boolean, description = "Your changes will not be saved.") {
  const [pending, setPending] = useState<{ proceed: () => void; focus: Element | null }>();
  useEffect(() => {
    if (!dirty) {
      setPending(undefined);
      return;
    }
    let following = false;
    const original = location.href;
    function ask(event: Event) {
      event.preventDefault();
      setPending({
        proceed: (event as CustomEvent<() => void>).detail,
        focus: document.activeElement,
      });
    }
    function click(e: MouseEvent) {
      if (
        following ||
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      )
        return;
      const link =
        e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !link ||
        link.target === "_blank" ||
        link.hasAttribute("download") ||
        link.origin !== location.origin
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      requestLeave(() => {
        following = true;
        try {
          link.click();
        } finally {
          following = false;
        }
      });
    }
    function before(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    const navigation = (
      window as Window & { navigation?: EventTarget & { currentEntry?: { index: number } } }
    ).navigation;
    let accepted = false;
    function traverse(e: Event) {
      const event = e as Event & {
        navigationType: string;
        destination: { index: number; sameDocument: boolean };
      };
      if (
        accepted ||
        event.navigationType !== "traverse" ||
        !event.cancelable ||
        !event.destination.sameDocument ||
        !navigation?.currentEntry
      )
        return;
      const delta = event.destination.index - navigation.currentEntry.index;
      if (!delta) return;
      e.preventDefault();
      requestLeave(() => {
        accepted = true;
        history.go(delta);
      });
    }
    function back(e: PopStateEvent) {
      if (accepted) {
        accepted = false;
        return;
      }
      // Browsers without cancellable traversal have already moved in history.
      if (!window.confirm("Discard unsaved changes?")) {
        e.stopImmediatePropagation();
        history.pushState(null, "", original);
      }
    }
    window.addEventListener(LEAVE, ask);
    document.addEventListener("click", click, true);
    window.addEventListener("beforeunload", before);
    navigation?.addEventListener("navigate", traverse);
    window.addEventListener("popstate", back, true);
    return () => {
      window.removeEventListener(LEAVE, ask);
      document.removeEventListener("click", click, true);
      window.removeEventListener("beforeunload", before);
      navigation?.removeEventListener("navigate", traverse);
      window.removeEventListener("popstate", back, true);
    };
  }, [dirty]);
  if (!dirty || !pending) return null;
  const stay = () => {
    setPending(undefined);
    const el = pending.focus;
    if (el instanceof HTMLElement) requestAnimationFrame(() => el.focus());
  };
  return (
    <UI.Dialog
      open
      onOpenChange={(open) => {
        if (!open) stay();
      }}
    >
      <UI.DialogContent>
        <UI.DialogTitle>Leave without saving?</UI.DialogTitle>
        <UI.DialogDescription>{description}</UI.DialogDescription>
        <UI.DialogFooter>
          <UI.Button onClick={stay}>Stay</UI.Button>
          <UI.Button
            variant="primary"
            onClick={() => {
              setPending(undefined);
              pending.proceed();
            }}
          >
            Leave
          </UI.Button>
        </UI.DialogFooter>
      </UI.DialogContent>
    </UI.Dialog>
  );
}

export function LoadingLine({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-3 font-medium">
      {children}
      <span aria-hidden className="h-3 w-28 rounded bg-ds-selected motion-safe:animate-pulse" />
    </p>
  );
}
export function RefreshNotice({
  resource,
  title,
  detail,
}: {
  resource: { refresh: () => void; issue?: string | undefined; error: string };
  title: string;
  detail: string;
}) {
  return (
    <Notice
      muted={resource.issue === "slow"}
      action={
        <UI.Button size="sm" onClick={resource.refresh}>
          Try again
        </UI.Button>
      }
    >
      <strong>{resource.issue === "slow" ? "Still loading" : title}</strong>{" "}
      <span className="text-ds-muted">
        {resource.issue !== "slow" ? resource.error + " " : ""}
        {detail}
      </span>
    </Notice>
  );
}
