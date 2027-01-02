FROM node:24-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.34.7 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json turbo.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/sdk/package.json packages/sdk/
COPY apps/cockpit/package.json apps/cockpit/
COPY examples/gorgias-cx/package.json examples/gorgias-cx/
COPY examples/vercel-eve-agent/package.json examples/vercel-eve-agent/
RUN pnpm install --frozen-lockfile --filter @archwayai/action-ledger-server...
COPY packages/core packages/core
COPY packages/server packages/server
RUN pnpm --filter @archwayai/action-ledger-server... build

FROM node:24-alpine
LABEL org.opencontainers.image.title="Archway Action Ledger Server" \
      org.opencontainers.image.description="Hook-in approvals, spend caps, kill switches, single-use warrants, and verifiable receipts for AI agents" \
      org.opencontainers.image.source="https://github.com/Archway-AI/archway-action-ledger" \
      org.opencontainers.image.vendor="Archway AI" \
      org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/core ./packages/core
COPY --from=builder --chown=node:node /app/packages/server ./packages/server
COPY --chown=node:node scripts/setup-app-role.sql ./scripts/setup-app-role.sql
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4100) + '/health', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "packages/server/dist/bin.mjs"]
