## Why

Explain the problem this change solves or link the related issue (for example, `Closes #123`).

## What changed

- Summarize the code, schema, or documentation changes.
- Note any breaking changes, migrations, or compatibility impacts.

## Verification

List the commands you ran and their results (for example, `pnpm verify` and `pnpm test:pg`). Include screenshots for UI changes.

## Checklist

- [ ] Commits are signed off with the Developer Certificate of Origin (`git commit -s`) under Apache-2.0 Section 5.
- [ ] Local checks pass (`pnpm verify` and `pnpm test:pg` against a disposable Postgres 18 test database).
- [ ] Clean-room check: no secrets, personal paths, private registry URLs, internal hostnames, or proprietary third-party fixtures.
- [ ] Added or updated GitHub Actions use full 40-character commit SHAs and `persist-credentials: false`.
