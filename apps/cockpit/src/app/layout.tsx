import type { Metadata } from "next";
import { Geist_Mono, Instrument_Sans } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { CockpitFrame } from "../components/cockpit-frame";

const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-instrument-sans",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-geist-mono",
  display: "swap",
});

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
      data-ds-preset="teal"
      data-ds-mode="light"
      className={`${instrumentSans.variable} ${geistMono.variable}`}
    >
      <body className="min-h-screen antialiased">
        <CockpitFrame>{children}</CockpitFrame>
      </body>
    </html>
  );
}
