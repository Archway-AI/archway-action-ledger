export interface OrgSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: string;
}

export const ORG_STORAGE_KEY = "al_selected_org_id";
export const ORG_CHANGE_EVENT = "al:org-change";

/**
 * Resolves the active organization strictly from the caller's authorized `orgs` list.
 * Precedence: valid URL `?org=` (matching org id or slug) -> valid stored org id -> first org.
 * Unknown or foreign org identifiers are rejected cleanly.
 */
export function resolveSelectedOrgId(
  orgs: readonly OrgSummary[],
  opts: { readonly queryOrg?: string | null; readonly storedOrg?: string | null } = {},
): string | null {
  if (orgs.length === 0) return null;
  const query = opts.queryOrg?.trim() || null;
  if (query) {
    const byQuery = orgs.find((o) => o.id === query || o.slug === query);
    if (byQuery) return byQuery.id;
  }
  const stored = opts.storedOrg?.trim() || null;
  if (stored) {
    const byStored = orgs.find((o) => o.id === stored);
    if (byStored) return byStored.id;
  }
  return orgs[0]?.id ?? null;
}

/**
 * Appends or replaces the `org` query param on relative Cockpit paths while preserving
 * existing query parameters and hash fragments. Never mutates external URLs.
 */
export function withOrgParam(href: string, orgId: string | null): string {
  if (!orgId || !href.startsWith("/") || href.startsWith("//")) return href;
  const hashIdx = href.indexOf("#");
  const base = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
  const qIdx = base.indexOf("?");
  const path = qIdx >= 0 ? base.slice(0, qIdx) : base;
  const params = new URLSearchParams(qIdx >= 0 ? base.slice(qIdx + 1) : "");
  params.set("org", orgId);
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ""}${hash}`;
}

export function readUrlOrgParam(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("org") || null;
}

export function readStoredOrgId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(ORG_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function writeStoredOrgId(orgId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (orgId) window.sessionStorage.setItem(ORG_STORAGE_KEY, orgId);
    else window.sessionStorage.removeItem(ORG_STORAGE_KEY);
  } catch {
    // ignore storage restriction errors
  }
}

export function notifyOrgChanged(orgId: string): void {
  if (typeof window === "undefined") return;
  writeStoredOrgId(orgId);
  window.dispatchEvent(new CustomEvent<string>(ORG_CHANGE_EVENT, { detail: orgId }));
}
