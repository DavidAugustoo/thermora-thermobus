FROM node:20-bullseye AS builder
ENV NODE_ENV=development
WORKDIR /workspace
RUN corepack enable

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY packages/common/package.json packages/common/tsconfig.json ./packages/common/
COPY packages/db/package.json packages/db/tsconfig.json ./packages/db/
COPY packages/sim/package.json packages/sim/tsconfig.json ./packages/sim/

RUN pnpm install --recursive

COPY . .
RUN pnpm --filter @thermobus/common build
RUN pnpm --filter @thermobus/db build
RUN pnpm --filter @thermobus/api build

FROM node:20-bullseye AS runner
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/package.json ./
COPY --from=builder /workspace/pnpm-workspace.yaml ./
COPY --from=builder /workspace/apps/api/package.json ./apps/api/package.json
COPY --from=builder /workspace/apps/api/dist ./apps/api/dist
COPY --from=builder /workspace/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /workspace/packages/common/package.json ./packages/common/package.json
COPY --from=builder /workspace/packages/common/dist ./packages/common/dist
COPY --from=builder /workspace/packages/db/package.json ./packages/db/package.json
COPY --from=builder /workspace/packages/db/dist ./packages/db/dist
COPY --from=builder /workspace/packages/db/node_modules ./packages/db/node_modules
COPY --from=builder /workspace/packages/db/sql ./packages/db/sql
COPY --from=builder /workspace/packages/sim/package.json ./packages/sim/package.json
COPY --from=builder /workspace/packages/sim/payloads ./packages/sim/payloads

CMD ["node", "apps/api/dist/index.js"]
