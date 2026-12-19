import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const currentDir = dirname(fileURLToPath(import.meta.url));
const MIGRATION_FILES = [
  "0001_init.sql",
  "0002_hooks_and_feedback.sql",
  "0003_perf_indexes.sql",
] as const;

function resolveMigrationFile(fileName: (typeof MIGRATION_FILES)[number]): string {
  const candidates = [
    join(currentDir, "migrations", fileName),
    join(currentDir, "..", "src", "db", "migrations", fileName),
    join(currentDir, "db", "migrations", fileName),
  ];
  for (const path of candidates) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      // try next candidate
    }
  }
  throw new Error(`Could not locate ${fileName} (tried: ${candidates.join(", ")})`);
}

function resolveMigrationSqls(): string[] {
  return MIGRATION_FILES.map((fileName) => resolveMigrationFile(fileName));
}

export function createPool(databaseUrl: string, max = 10): pg.Pool {
  // Avoid startup `statement_timeout` (rejected by Neon/PgBouncer `-pooler` endpoints);
  // enforce client-side `query_timeout` plus transaction-local `statement_timeout` inside `withOrgTx`.
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
    application_name: "archway-action-ledger",
  });
  pool.on("error", (err) => {
    console.error("[action-ledger] idle pg client error:", err.message);
  });
  return pool;
}

export async function runMigrations(pool: pg.Pool): Promise<void> {
  const sqls = resolveMigrationSqls();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const sql of sqls) {
      await client.query(sql);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn` inside a Postgres transaction with `app.org_id` pinned via `SET LOCAL`,
 * providing database-enforced tenant RLS alongside explicit WHERE predicates.
 */
export async function withOrgTx<T>(
  pool: pg.Pool,
  orgId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('statement_timeout', '15000', true), set_config('app.org_id', $1, true)",
      [orgId],
    );
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore secondary rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}
