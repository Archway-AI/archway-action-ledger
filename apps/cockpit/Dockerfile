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
RUN pnpm install --frozen-lockfile --filter @archwayai/action-ledger-cockpit...
COPY packages/core packages/core
COPY packages/server packages/server
COPY apps/cockpit apps/cockpit
ARG NEXT_PUBLIC_ACTION_LEDGER_URL=same-origin
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_ACTION_LEDGER_URL=${NEXT_PUBLIC_ACTION_LEDGER_URL}
RUN pnpm --filter @archwayai/action-ledger-cockpit... build

FROM node:24-alpine
LABEL org.opencontainers.image.title="Archway Action Ledger Cockpit" \
      org.opencontainers.image.description="Archway Action Ledger human approval inbox, activity review, and verifiable receipt UI" \
      org.opencontainers.image.source="https://github.com/Archway-AI/archway-action-ledger" \
      org.opencontainers.image.vendor="Archway AI" \
      org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=4111
COPY --from=builder --chown=node:node /app/apps/cockpit/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/cockpit/.next/static ./apps/cockpit/.next/static
USER node
EXPOSE 4111
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4111) + '/health', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/cockpit/server.js"]
