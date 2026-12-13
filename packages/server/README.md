# @archwayai/action-ledger-server

HTTP governance server for **Archway Action Ledger** (Apache-2.0): Hono API, Better Auth (`1.7.29`), single Postgres 17 migration (`0001_init.sql`), strictly fail-closed `FORCE ROW LEVEL SECURITY`, `UPDATE`/`DELETE`/`TRUNCATE`-blocked append-only `al_receipts`, and Slack Model D approval buttons.

## Quick Start

```bash
DATABASE_URL=postgres://... \
ACTION_LEDGER_AUTH_SECRET=$(openssl rand -hex 32) \
ACTION_LEDGER_WARRANT_SECRET=$(openssl rand -hex 32) \
npx @archwayai/action-ledger-server
```

## Programmatic Usage

```ts
import {
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  runMigrations,
  serveHttp,
} from "@archwayai/action-ledger-server";
```

See the [Archway Action Ledger README](https://github.com/Archway-AI/archway-action-ledger#readme) for Docker Compose, Vercel + Neon deployment, and Slack Model D setup.
