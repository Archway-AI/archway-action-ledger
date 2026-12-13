import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const currentDir = dirname(fileURLToPath(import.meta.url));

function resolveMigrationSql(): string {
  const candidates = [
    join(currentDir, "migrations", "0001_init.sql"),
    join(currentDir, "..", "src", "db", "migrations", "0001_init.sql"),
    join(currentDir, "db", "migrations", "0001_init.sql"),
  ];
  for (const p of candidates) {
    try {
      return readFileSync(p, "utf8");
    } catch {
      // try next candidate
    }
  }
  throw new Error(`Could not locate 0001_init.sql (tried: ${candidates.join(", ")})`);
}

export function createPool(databaseUrl: string, max = 10): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: "archway-action-ledger",
  });
}

export async function runMigrations(pool: pg.Pool): Promise<void> {
  const sql = resolveMigrationSql();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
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
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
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
