# Contributing

## Developer Certificate of Origin (DCO)

Every commit must be signed off, certifying the [Developer Certificate of Origin](https://developercertificate.org/)
(you wrote the change or have the right to submit it under Apache-2.0). Sign off with:

```sh
git commit -s -m "your message"
```

This appends `Signed-off-by: Your Name <you@example.com>`, and the email must match the commit's
author or committer. Forgot? Amend with `git commit --amend -s --no-edit`, or for a branch
`git rebase --signoff main`. CI runs `scripts/dco-check.ts` on every pull request and fails on any
commit without a trailer sign-off, merge commits included.

## Workflow

- Node 24 LTS (`.node-version`) and pnpm 10 (`packageManager` in `package.json`).
- Run the exact CI suite locally:
  `pnpm install --frozen-lockfile && pnpm budget:check && pnpm build && pnpm lint && pnpm typecheck && pnpm test`
- Run real Postgres 17 integration tests against a **disposable** `*_test` database:
  `TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/archway_action_ledger_test pnpm test:pg`
- Public OSS only: Apache-2.0 license, public `@archwayai/*` scope, zero private dependencies.
