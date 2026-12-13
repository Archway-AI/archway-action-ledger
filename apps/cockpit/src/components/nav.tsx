"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArchwayMark } from "@archwayai/ui/brand";
import { cockpitApi } from "../lib/api";

const LINKS = [
  { href: "/requests", label: "Needs you" },
  { href: "/ledger", label: "Receipt ledger" },
  { href: "/brief", label: "Executive brief" },
  { href: "/controls", label: "Policy & kill switch" },
] as const;

export function CockpitNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [userLabel, setUserLabel] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void cockpitApi
      .me()
      .then((res) => {
        if (active) setUserLabel(res.user.name || res.user.email);
      })
      .catch(() => {
        if (active) setUserLabel(null);
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  async function onSignOut() {
    try {
      await cockpitApi.signOut();
    } catch {
      // ignore sign-out transport errors and return to /sign-in
    }
    setUserLabel(null);
    router.push("/sign-in");
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-ds-line pb-4">
      <Link href="/requests" className="flex items-center gap-2.5 text-ds-foreground">
        <ArchwayMark size={22} />
        <span className="text-base font-semibold tracking-tight">Action Ledger</span>
      </Link>
      <nav aria-label="Primary" className="flex flex-wrap items-center gap-1.5">
        {LINKS.map((item) => {
          const active = pathname === item.href || (pathname === "/" && item.href === "/requests");
          return (
            <Link
              key={item.href}
              href={item.href}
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
        {userLabel ? (
          <div className="ml-2 flex items-center gap-2">
            <span className="text-xs font-medium text-ds-muted" data-session-state="signed-in">
              {userLabel}
            </span>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="rounded-md border border-ds-line px-3 py-1.5 text-sm font-medium text-ds-muted hover:bg-ds-subtle hover:text-ds-foreground"
            >
              Sign out
            </button>
          </div>
        ) : (
          <Link
            href="/sign-in"
            aria-current={pathname === "/sign-in" ? "page" : undefined}
            className="ml-2 rounded-md border border-ds-line px-3 py-1.5 text-sm font-medium text-ds-muted hover:text-ds-foreground"
          >
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}
