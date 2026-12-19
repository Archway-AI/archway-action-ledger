import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Automated packed-tarball consumer verification (`pnpm pack:check`).
 *
 * Packs `@archwayai/action-ledger-core`, `@archwayai/action-ledger-server`, and `@archwayai/action-ledger`,
 * verifies tarball manifests and legal files, installs them into a clean temp consumer project outside
 * the monorepo, typechecks under strict mode (`skipLibCheck: false`, no `@types/pg`), exercises all
 * 5 public ESM entrypoints, and runs the packaged `action-ledger verify-receipt` CLI.
 */

const repoRoot = resolve(import.meta.dirname, "..");
const rootPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
  version: string;
};
const expectedVersion = rootPkg.version;

const packDir = mkdtempSync(join(tmpdir(), "al-pack-"));
const consumerDir = mkdtempSync(join(tmpdir(), "al-consumer-"));

function run(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

try {
  const pkgDirs = ["packages/core", "packages/server", "packages/sdk"] as const;
  const tarballs: Record<string, string> = {};

  for (const rel of pkgDirs) {
    const out = run("pnpm", ["pack", "--pack-destination", packDir], join(repoRoot, rel)).trim();
    const lines = out.split(/\r?\n/).filter(Boolean);
    const tgz = lines[lines.length - 1]!;
    const key = rel.split("/")[1]!;
    tarballs[key] = tgz;

    const pkgJsonInTar = run("tar", ["-xzOf", tgz, "package/package.json"], packDir);
    if (pkgJsonInTar.includes("workspace:")) {
      throw new Error(`Tarball ${tgz} leaked workspace:* specifier`);
    }
    const parsed = JSON.parse(pkgJsonInTar) as {
      name: string;
      version: string;
      license?: string;
      mcpName?: string;
      dependencies?: Record<string, string>;
      repository?: { url?: string };
      homepage?: string;
      bugs?: { url?: string };
      engines?: { node?: string };
    };
    if (parsed.version !== expectedVersion) {
      throw new Error(`Tarball ${tgz} version ${parsed.version} !== ${expectedVersion}`);
    }
    if (parsed.license !== "Apache-2.0") {
      throw new Error(`Tarball ${tgz} license ${parsed.license} !== Apache-2.0`);
    }
    if (
      (key === "server" || key === "sdk") &&
      parsed.dependencies?.["@archwayai/action-ledger-core"] !== expectedVersion
    ) {
      throw new Error(
        `Tarball ${tgz} core dependency ${parsed.dependencies?.["@archwayai/action-ledger-core"]} !== ${expectedVersion}`,
      );
    }
    if (
      !parsed.repository?.url?.includes("Archway-AI/archway-action-ledger") ||
      !parsed.homepage ||
      !parsed.bugs?.url ||
      !parsed.engines?.node
    ) {
      throw new Error(`Tarball ${tgz} missing required npm metadata`);
    }

    const tarEntries = new Set(
      run("tar", ["-tzf", tgz], packDir)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    for (const required of ["package/README.md", "package/LICENSE", "package/NOTICE"]) {
      if (!tarEntries.has(required)) {
        throw new Error(`Tarball ${tgz} is missing ${required}`);
      }
    }
    if (
      key === "server" &&
      (!tarEntries.has("package/src/db/migrations/0001_init.sql") ||
        !tarEntries.has("package/src/db/migrations/0002_hooks_and_feedback.sql") ||
        !tarEntries.has("package/src/db/migrations/0003_perf_indexes.sql"))
    ) {
      throw new Error(`Server tarball ${tgz} missing SQL migrations`);
    }
    if (key === "sdk") {
      if (!tarEntries.has("package/server.json")) {
        throw new Error(`SDK tarball ${tgz} missing server.json`);
      }
      if (parsed.mcpName !== "io.github.Archway-AI/action-ledger") {
        throw new Error(`SDK tarball ${tgz} has unexpected mcpName: ${parsed.mcpName}`);
      }
    }
  }

  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify(
      {
        name: "action-ledger-pack-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies: {
          "@archwayai/action-ledger-core": `file:${tarballs["core"]}`,
          "@archwayai/action-ledger-server": `file:${tarballs["server"]}`,
          "@archwayai/action-ledger": `file:${tarballs["sdk"]}`,
        },
        devDependencies: {
          typescript: "5.9.3",
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(consumerDir, "pnpm-workspace.yaml"),
    `overrides:\n  "@archwayai/action-ledger-core": "file:${tarballs["core"]}"\n  "@archwayai/action-ledger-server": "file:${tarballs["server"]}"\n  "@archwayai/action-ledger": "file:${tarballs["sdk"]}"\n`,
  );

  run("pnpm", ["install", "--no-frozen-lockfile"], consumerDir);

  mkdirSync(join(consumerDir, "src"), { recursive: true });
  writeFileSync(
    join(consumerDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          skipLibCheck: false,
          noEmit: true,
        },
        include: ["src/strict-types.ts"],
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(consumerDir, "src", "strict-types.ts"),
    `import { verifyReceiptChain } from "@archwayai/action-ledger-core";
import { createActionLedgerAuth, createActionLedgerService, createApp, createPool, runMigrations } from "@archwayai/action-ledger-server";
import { createActionLedger } from "@archwayai/action-ledger";
import { governedTool } from "@archwayai/action-ledger/ai-sdk";
import { handleMcpRequest } from "@archwayai/action-ledger/mcp";

export const wired = {
  verifyReceiptChain,
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  runMigrations,
  createActionLedger,
  governedTool,
  handleMcpRequest,
};
`,
  );
  writeFileSync(
    join(consumerDir, "src", "smoke.mjs"),
    `import { writeFileSync } from "node:fs";
import {
  DIGEST_DOMAINS,
  GENESIS_PREV_HASH,
  buildReceipt,
  canonicalDigest,
  deriveSubjectPepper,
  hashSubjectRef,
  newId,
  signWarrant,
  verifyReceiptChain,
  verifyWarrantToken,
} from "@archwayai/action-ledger-core";
import { createActionLedgerAuth, createActionLedgerService, createApp, createPool, runMigrations } from "@archwayai/action-ledger-server";
import { createActionLedger } from "@archwayai/action-ledger";
import { governedTool } from "@archwayai/action-ledger/ai-sdk";
import { MCP_TOOLS, handleMcpRequest } from "@archwayai/action-ledger/mcp";

if (typeof createApp !== "function" || typeof runMigrations !== "function" || typeof createActionLedgerAuth !== "function" || typeof createActionLedgerService !== "function") {
  throw new Error("server exports missing");
}
if (typeof createActionLedger !== "function" || typeof governedTool !== "function" || typeof handleMcpRequest !== "function") {
  throw new Error("sdk exports missing");
}
if (MCP_TOOLS.some((t) => t.name.includes("approve") || t.name.includes("decide"))) {
  throw new Error("unsafe MCP tool");
}

const secret = "packed-consumer-secret-minimum-32-bytes-long!!";
const digest = canonicalDigest(DIGEST_DOMAINS.actionPayload, { orderId: "ORD-1" });
const token = signWarrant({
  warrantId: newId("warrant"),
  actionId: "act_1",
  orgId: "org_1",
  agentId: "agt_1",
  action: "commerce.order.tag",
  payloadSha256: digest,
  issuedAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
}, secret);
if (!verifyWarrantToken(token, secret, { expectedOrgId: "org_1", expectedAgentId: "agt_1" }).ok) {
  throw new Error("warrant verify failed");
}

const r1 = buildReceipt({
  id: newId("receipt"),
  orgId: "org_1",
  seq: 1,
  verb: "action.proposed",
  actionId: "act_1",
  actorType: "agent",
  actorId: "agt_1",
  payloadSha256: digest,
  subjectRef: hashSubjectRef("org_1", "cust_1", deriveSubjectPepper(secret)),
  body: { action: "commerce.order.tag" },
  createdAt: new Date().toISOString(),
  prevHash: GENESIS_PREV_HASH,
});
if (!verifyReceiptChain([r1]).ok) throw new Error("receipt verify failed");
writeFileSync("receipts.json", JSON.stringify({ receipts: [r1] }));
`,
  );

  run("./node_modules/.bin/tsc", ["--noEmit"], consumerDir);
  run("node", ["src/smoke.mjs"], consumerDir);
  const cliOut = run(
    "./node_modules/.bin/action-ledger",
    ["verify-receipt", "receipts.json"],
    consumerDir,
  ).trim();
  const parsedCli = JSON.parse(cliOut) as { ok: boolean; count: number };
  if (!parsedCli.ok || parsedCli.count !== 1) {
    throw new Error(`CLI verify-receipt failed: ${cliOut}`);
  }

  // Exercise packaged stdio MCP server (`action-ledger mcp`) cleanly
  const mcpInput = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    "",
  ].join("\n");
  const mcpOut = execFileSync("./node_modules/.bin/action-ledger", ["mcp"], {
    cwd: consumerDir,
    input: mcpInput,
    env: {
      ...process.env,
      ACTION_LEDGER_URL: "http://127.0.0.1:4100",
      ACTION_LEDGER_API_KEY: "al_dev_pack_check_only",
    },
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  })
    .trim()
    .split(/\r?\n/)
    .map(
      (l) =>
        JSON.parse(l) as {
          id: number;
          result?: { tools?: Array<{ name: string }>; serverInfo?: { version: string } };
        },
    );
  if (mcpOut.length !== 3) {
    throw new Error(
      `Expected 3 MCP responses (notifications must stay silent), got ${mcpOut.length}`,
    );
  }
  if (mcpOut[0]?.result?.serverInfo?.version !== expectedVersion) {
    throw new Error(`Unexpected MCP serverInfo.version: ${JSON.stringify(mcpOut[0])}`);
  }
  if (mcpOut[1]?.id !== 2 || !mcpOut[1]?.result) {
    throw new Error(`Unexpected MCP ping response: ${JSON.stringify(mcpOut[1])}`);
  }
  const mcpToolNames = (mcpOut[2]?.result?.tools ?? []).map((t) => t.name);
  if (
    mcpToolNames.length !== 7 ||
    mcpToolNames.some(
      (n) => n.includes("approve") || n.includes("decide") || n.includes("write_feedback"),
    )
  ) {
    throw new Error(`Unexpected MCP tools: ${JSON.stringify(mcpToolNames)}`);
  }

  console.log(
    `[pack-check] OK (version=${expectedVersion}, strictTscSkipLibCheckFalse=true, cliVerify=true, stdioMcp=true)`,
  );
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(consumerDir, { recursive: true, force: true });
}
