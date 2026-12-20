import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Clean-room public OSS hygiene & supply-chain gate.
 *
 * Verifies every tracked file in the repository has:
 * - Zero local machine paths (/Users/..., C:\Users\...)
 * - Zero private npm scope or git+ssh dependencies outside explicit negative tests/guards
 * - Zero Tailscale/CGNAT private IP literals (100.64.0.0/10)
 * - Full 40-hex SHA pinning and persist-credentials: false on all GitHub Actions workflows
 * - Apache-2.0 LICENSE and NOTICE (referencing https://archwayai.com) byte-identical across root and publishable packages
 */

const root = resolve(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean);

const failures: string[] = [];

const NEGATIVE_GUARD_ALLOWLIST = new Set([
  "apps/cockpit/src/cockpit.test.ts",
  "scripts/budget-check.ts",
  "scripts/hygiene-check.ts",
]);

const LOCAL_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)/;
const PRIVATE_SCOPE_RE = /@archway-ai\//;
const GIT_SSH_RE = /git\+ssh:\/\//;
const CGNAT_IP_RE = /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/;
const ACTION_USES_RE = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm;
const PINNED_SHA_RE = /@[0-9a-f]{40}$/;
const CREATE_AL_TABLE_RE =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(al_[a-z0-9_]+)\s*\(([\s\S]*?)\)\s*;/gi;
const DIRECT_FORCE_RLS_RE =
  /ALTER\s+TABLE\s+(al_[a-z0-9_]+)\s+FORCE\s+ROW\s+LEVEL\s+SECURITY\s*;/gi;
const LOOP_FORCE_RLS_ARRAY_RE =
  /SELECT\s+unnest\s*\(\s*ARRAY\s*\[([\s\S]*?)\]\s*\)[\s\S]*?FORCE\s+ROW\s+LEVEL\s+SECURITY/gi;

function checkCheckoutSteps(rel: string, content: string): string[] {
  const lines = content.split(/\r?\n/);
  const errs: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^(\s*)-\s+uses:\s*actions\/checkout@/.exec(line);
    if (!match) continue;
    const stepIndent = match[1]!.length;
    let foundPersistFalse = false;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (next.trim() === "" || next.trim().startsWith("#")) continue;
      const nextIndent = next.length - next.trimStart().length;
      if (nextIndent <= stepIndent) break;
      if (/^\s*persist-credentials:\s*false\b/.test(next)) {
        foundPersistFalse = true;
        break;
      }
    }
    if (!foundPersistFalse) {
      errs.push(`${rel}:${i + 1}: actions/checkout step must set persist-credentials: false`);
    }
  }
  return errs;
}

for (const rel of files) {
  let content: string;
  try {
    content = readFileSync(resolve(root, rel), "utf8");
  } catch {
    continue;
  }
  if (content.includes("\0")) continue;

  if (LOCAL_PATH_RE.test(content) && rel !== "scripts/hygiene-check.ts") {
    failures.push(`${rel}: contains local user path literal`);
  }
  if (CGNAT_IP_RE.test(content) && rel !== "scripts/hygiene-check.ts") {
    failures.push(`${rel}: contains private CGNAT/Tailscale IP literal`);
  }
  if (PRIVATE_SCOPE_RE.test(content) && !NEGATIVE_GUARD_ALLOWLIST.has(rel)) {
    failures.push(`${rel}: contains private scope reference`);
  }
  if (GIT_SSH_RE.test(content) && !NEGATIVE_GUARD_ALLOWLIST.has(rel)) {
    failures.push(`${rel}: contains git+ssh:// dependency or URL`);
  }

  if (rel.startsWith(".github/workflows/") && (rel.endsWith(".yml") || rel.endsWith(".yaml"))) {
    for (const match of content.matchAll(ACTION_USES_RE)) {
      const ref = match[1] ?? "";
      if (ref.startsWith("./")) continue;
      if (!PINNED_SHA_RE.test(ref)) {
        failures.push(`${rel}: GitHub Action '${ref}' is not pinned to a full 40-char commit SHA`);
      }
    }
    failures.push(...checkCheckoutSteps(rel, content));
  }
}

const rootLicense = readFileSync(resolve(root, "LICENSE"), "utf8");
const rootNotice = readFileSync(resolve(root, "NOTICE"), "utf8");
if (!rootNotice.includes("https://archwayai.com")) {
  failures.push("NOTICE: must reference https://archwayai.com");
}

for (const pkg of ["packages/core", "packages/server", "packages/sdk"]) {
  const pkgLicense = readFileSync(resolve(root, pkg, "LICENSE"), "utf8");
  const pkgNotice = readFileSync(resolve(root, pkg, "NOTICE"), "utf8");
  if (pkgLicense !== rootLicense) {
    failures.push(`${pkg}/LICENSE differs from root LICENSE`);
  }
  if (pkgNotice !== rootNotice) {
    failures.push(`${pkg}/NOTICE differs from root NOTICE`);
  }
}

const rootPkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
  version: string;
};
for (const pkg of ["packages/core", "packages/server", "packages/sdk", "apps/cockpit"]) {
  const manifest = JSON.parse(readFileSync(resolve(root, pkg, "package.json"), "utf8")) as {
    version: string;
    mcpName?: string;
  };
  if (manifest.version !== rootPkg.version) {
    failures.push(`${pkg}/package.json version ${manifest.version} !== ${rootPkg.version}`);
  }
  if (pkg === "packages/sdk") {
    const serverJson = JSON.parse(readFileSync(resolve(root, pkg, "server.json"), "utf8")) as {
      name: string;
      description: string;
      version: string;
      packages: Array<{ version: string }>;
    };
    if (manifest.mcpName !== serverJson.name) {
      failures.push(`packages/sdk/package.json mcpName !== server.json name (${serverJson.name})`);
    }
    if (serverJson.description.length > 100) {
      failures.push(
        `packages/sdk/server.json description length ${serverJson.description.length} > 100 (Official MCP Registry schema maxLength)`,
      );
    }
    if (
      serverJson.version !== rootPkg.version ||
      serverJson.packages.length === 0 ||
      serverJson.packages.some((entry) => entry.version !== rootPkg.version)
    ) {
      failures.push(`packages/sdk/server.json version mismatch with ${rootPkg.version}`);
    }
    const mcpSource = readFileSync(resolve(root, "packages/sdk/src/mcp.ts"), "utf8");
    if (!mcpSource.includes(`version: "${rootPkg.version}"`)) {
      failures.push(`packages/sdk/src/mcp.ts serverInfo.version !== ${rootPkg.version}`);
    }
  }
}

const migrationFiles = files.filter(
  (rel) => rel.startsWith("packages/server/src/db/migrations/") && rel.endsWith(".sql"),
);
const tenantTables = new Map<string, string>();
const forcedRlsTables = new Set<string>();
for (const rel of migrationFiles) {
  const sql = readFileSync(resolve(root, rel), "utf8");
  for (const match of sql.matchAll(CREATE_AL_TABLE_RE)) {
    const table = match[1]!;
    const body = match[2] ?? "";
    if (/\borg_id\b/i.test(body)) {
      tenantTables.set(table, rel);
    }
  }
  for (const match of sql.matchAll(DIRECT_FORCE_RLS_RE)) {
    forcedRlsTables.add(match[1]!);
  }
  for (const match of sql.matchAll(LOOP_FORCE_RLS_ARRAY_RE)) {
    const arrayText = match[1] ?? "";
    for (const item of arrayText.matchAll(/'(al_[a-z0-9_]+)'/gi)) {
      forcedRlsTables.add(item[1]!);
    }
  }
}
for (const [table, rel] of tenantTables) {
  if (!forcedRlsTables.has(table)) {
    failures.push(
      `${rel}: tenant table '${table}' defines org_id without FORCE ROW LEVEL SECURITY; add ALTER TABLE ${table} ENABLE/FORCE ROW LEVEL SECURITY and a tenant_isolation policy keyed on current_setting('app.org_id', true)`,
    );
  }
}

if (failures.length > 0) {
  console.error("[hygiene-check] FAILED:\n  " + failures.join("\n  "));
  process.exit(1);
}

console.log(`[hygiene-check] OK (${files.length} tracked files checked)`);
