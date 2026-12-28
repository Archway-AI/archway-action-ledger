import type { Metadata } from "next";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/geist-mono";
import type { ReactNode } from "react";
import "./globals.css";
import { CockpitFrame } from "../components/cockpit-frame";

export const metadata: Metadata = {
  title: "Action Ledger | Archway",
  description: "Review agent approvals, activity, controls, and receipts.",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html
      lang="en"
      data-ds-surface="app"
      data-ds-theme="archway"
      data-ds-preset="ink"
      data-ds-mode="light"
    >
      <body className="min-h-screen antialiased">
        <CockpitFrame>{children}</CockpitFrame>
      </body>
    </html>
  );
}
