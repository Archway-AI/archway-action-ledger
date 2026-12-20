import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const MAX_PROD_SRC_LOC = 15_000;
const MAX_SQL_MIGRATIONS = 10;
const MAX_WORKSPACE_PACKAGES = 6;
const FORBIDDEN_MEMORY_DB_DEPS = new Set([
  "pg-mem",
  "@electric-sql/pglite",
  "pglite",
  "better-sqlite3",
  "sql.js",
  "sqlite3",
  "memdb",
]);

const root = resolve(import.meta.dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name === ".next" || name === "out") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const packages = ["packages", "apps"].flatMap((top) => {
  try {
    return readdirSync(join(root, top))
      .map((name) => join(root, top, name))
      .filter((dir) => statSync(dir).isDirectory());
  } catch {
    return [];
  }
});

const examples = (() => {
  try {
    return readdirSync(join(root, "examples"))
      .map((name) => join(root, "examples", name))
      .filter((dir) => statSync(dir).isDirectory());
  } catch {
    return [];
  }
})();

let prodSrcLoc = 0;
let sqlMigrations = 0;
const privateDeps: string[] = [];
const memoryDbDeps: string[] = [];

for (const pkgDir of [root, ...packages, ...examples]) {
  const pkgJsonPath = join(pkgDir, "package.json");
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const [dep, spec] of Object.entries({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    })) {
      if (dep.startsWith("@archway-ai/") || spec.startsWith("git+ssh://")) {
        privateDeps.push(`${relative(root, pkgJsonPath)}: ${dep} -> ${spec}`);
      }
      if (FORBIDDEN_MEMORY_DB_DEPS.has(dep)) {
        memoryDbDeps.push(`${relative(root, pkgJsonPath)}: ${dep}`);
      }
    }
  } catch {
    // ignore missing package.json
  }
}

for (const pkgDir of packages) {
  for (const file of walk(join(pkgDir, "src"))) {
    if (file.endsWith(".sql")) {
      sqlMigrations++;
      continue;
    }
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(file)) continue;
    if (/\.(test|spec|pg\.test)\.(ts|tsx|js|mjs)$/.test(file)) continue;
    const content = readFileSync(file, "utf8");
    prodSrcLoc += content === "" ? 0 : content.split("\n").length;
  }
}

const failures: string[] = [];
if (packages.length > MAX_WORKSPACE_PACKAGES) {
  failures.push(`workspace packages ${packages.length} > ${MAX_WORKSPACE_PACKAGES}`);
}
if (prodSrcLoc > MAX_PROD_SRC_LOC) {
  failures.push(`production src LOC ${prodSrcLoc} > ${MAX_PROD_SRC_LOC}`);
}
if (sqlMigrations > MAX_SQL_MIGRATIONS) {
  failures.push(`SQL migrations ${sqlMigrations} > ${MAX_SQL_MIGRATIONS}`);
}
if (privateDeps.length > 0) {
  failures.push(`private/SSH dependencies forbidden in public OSS:\n  ${privateDeps.join("\n  ")}`);
}
if (memoryDbDeps.length > 0) {
  failures.push(
    `in-memory DB emulator dependencies forbidden; test directly against Postgres 17 via pnpm test:pg:\n  ${memoryDbDeps.join("\n  ")}`,
  );
}

console.log(
  `[budget-check] packages=${packages.length}/${MAX_WORKSPACE_PACKAGES} examples=${examples.length} prodSrcLoc=${prodSrcLoc}/${MAX_PROD_SRC_LOC} sqlMigrations=${sqlMigrations}/${MAX_SQL_MIGRATIONS} privateDeps=${privateDeps.length} memoryDbDeps=${memoryDbDeps.length}`,
);

if (failures.length > 0) {
  console.error("[budget-check] FAILED:\n- " + failures.join("\n- "));
  process.exit(1);
}
