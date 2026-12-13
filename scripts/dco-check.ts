import { execFileSync } from "node:child_process";

const range = process.argv[2] ?? "HEAD~1..HEAD";
const log = execFileSync("git", ["log", "--no-merges", "--format=%H%x1f%B%x1e", range], {
  encoding: "utf8",
});

const failures: string[] = [];
for (const entry of log.split("\x1e")) {
  const trimmed = entry.trim();
  if (!trimmed) continue;
  const [sha, body = ""] = trimmed.split("\x1f");
  if (!/^Signed-off-by:\s+.+<[^>]+>$/m.test(body)) {
    failures.push(`${sha?.slice(0, 10)}: missing Signed-off-by trailer`);
  }
}

if (failures.length > 0) {
  console.error("[dco-check] FAILED:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(`[dco-check] OK (${range})`);
