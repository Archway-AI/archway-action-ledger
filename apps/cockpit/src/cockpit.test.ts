import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cockpitRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("apps/cockpit invariants", () => {
  it("uses public @archwayai/ui with zero vendored tarballs or @base-ui/react", () => {
    const pkg = JSON.parse(readFileSync(join(cockpitRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@archwayai/ui"]).toMatch(/^\^0\.2\./);
    expect(pkg.dependencies["@base-ui/react"]).toBeUndefined();
    expect(Object.keys(pkg.dependencies).some((dep) => dep.startsWith("@archway-ai/"))).toBe(false);
  });

  it("keeps Executive Brief strictly read-only with zero approval buttons", () => {
    const briefSrc = readFileSync(join(cockpitRoot, "src/app/brief/page.tsx"), "utf8");
    expect(briefSrc).toContain('data-read-only="true"');
    expect(briefSrc).toContain("ExecutiveAwarenessList");
    expect(briefSrc).not.toMatch(/<Button|onApprove|decide\(/);
  });

  it("scans @archwayai/ui/dist in Tailwind v4 globals.css so shared components stay styled", () => {
    const css = readFileSync(join(cockpitRoot, "src/app/globals.css"), "utf8");
    expect(css).toContain('@source "../../node_modules/@archwayai/ui/dist"');
  });
});
