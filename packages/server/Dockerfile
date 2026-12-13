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
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/core ./packages/core
COPY --from=builder --chown=node:node /app/packages/server ./packages/server
USER node
EXPOSE 4100
CMD ["node", "packages/server/dist/bin.mjs"]
