export interface OrgSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: string;
}

export function membershipLabels(orgs: readonly OrgSummary[]) {
  const key = (org: OrgSummary) => (org.name.trim() || org.slug).replace(/\s+/g, " ").toLowerCase();
  const counts = new Map<string, number>();
  for (const org of orgs) {
    const name = key(org);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  return (org: OrgSummary) => {
    const name = org.name.trim();
    if (!name || name === org.slug) return { title: org.slug, option: org.slug };
    if (counts.get(key(org)) === 1) return { title: name, option: name + " · " + org.slug };
    const label = org.slug + " · " + name;
    return { title: label, option: label };
  };
}

export const ORG_STORAGE_KEY = "al_selected_org_id";
export const ORG_CHANGE_EVENT = "al:org-change";

export function resolveSelectedOrgId(
  orgs: readonly OrgSummary[],
  opts: {
    readonly choose?: boolean;
    readonly queryOrg?: string | null;
    readonly storedOrg?: string | null;
  } = {},
): string | null {
  if (opts.choose) return null;
  const query = opts.queryOrg?.trim() || null;
  return (
    orgs.find((o) => o.id === query)?.id ??
    orgs.find((o) => o.slug === query)?.id ??
    orgs.find((o) => o.id === opts.storedOrg?.trim())?.id ??
    orgs[0]?.id ??
    null
  );
}

export function withOrgParam(href: string, orgId: string | null): string {
  if (!orgId || !href.startsWith("/") || href.startsWith("//")) return href;
  const hashIdx = href.indexOf("#");
  const base = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
  const qIdx = base.indexOf("?");
  const path = qIdx >= 0 ? base.slice(0, qIdx) : base;
  const params = new URLSearchParams(qIdx >= 0 ? base.slice(qIdx + 1) : "");
  params.set("org", orgId);
  return `${path}?${params}${hash}`;
}

// Never relay Console IDs or arbitrary return paths to another account.
export function entryPaths(params: URLSearchParams, path = "/sign-in") {
  const activity =
    path === "/activity" || (path === "/sign-in" && params.get("chooseOrg") === "activity");
  const page = activity ? "/activity" : "/requests";
  const marker = activity ? "?chooseOrg=activity" : "?chooseOrg=1";
  const choice = params.has("org_id") || params.has("chooseOrg") ? marker : "";
  return { page, choice, signInHref: "/sign-in" + (activity ? marker : choice) };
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
  } catch {}
}

export function notifyOrgChanged(orgId: string): void {
  if (typeof window === "undefined") return;
  writeStoredOrgId(orgId);
  window.dispatchEvent(new CustomEvent<string>(ORG_CHANGE_EVENT, { detail: orgId }));
}
