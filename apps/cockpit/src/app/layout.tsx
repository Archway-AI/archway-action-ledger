import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { CockpitNav } from "../components/nav";

export const metadata: Metadata = {
  title: "Action Ledger — Archway",
  description: "Approvals, kill switches, and verifiable receipts for AI agents.",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en" data-ds-preset="ink" data-ds-theme="light">
      <body className="min-h-screen antialiased">
        <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-4 py-6 sm:px-6">
          <CockpitNav />
          <main className="flex-1 py-6">{children}</main>
        </div>
      </body>
    </html>
  );
}
