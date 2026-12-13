import { execFileSync } from "node:child_process";

const range = process.argv[2] ?? "HEAD~1..HEAD";
const log = execFileSync("git", ["log", "--format=%H%x1f%ae%x1f%ce%x1f%B%x1e", range], {
  encoding: "utf8",
});

const failures: string[] = [];
for (const entry of log.split("\x1e")) {
  const trimmed = entry.trim();
  if (!trimmed) continue;
  const [sha, authorEmail = "", committerEmail = "", body = ""] = trimmed.split("\x1f");
  const matches = Array.from(body.matchAll(/^Signed-off-by:\s+.+<([^>]+)>$/gm));
  if (matches.length === 0) {
    failures.push(`${sha?.slice(0, 10)}: missing Signed-off-by trailer`);
    continue;
  }
  const allowed = new Set(
    [authorEmail, committerEmail].map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const hasMatchingEmail = matches.some((m) => allowed.has((m[1] ?? "").trim().toLowerCase()));
  if (!hasMatchingEmail) {
    failures.push(
      `${sha?.slice(0, 10)}: Signed-off-by email does not match author (${authorEmail}) or committer (${committerEmail})`,
    );
  }
}

if (failures.length > 0) {
  console.error("[dco-check] FAILED:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(`[dco-check] OK (${range})`);
