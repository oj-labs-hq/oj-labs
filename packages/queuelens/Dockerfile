# syntax=docker/dockerfile:1.7
# Build from the repository root:
#   docker build -f packages/queuelens/Dockerfile -t oj-labs/queuelens .

FROM node:22.12-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/queuelens/package.json packages/queuelens/
COPY examples/queue-integration/package.json examples/queue-integration/
RUN pnpm install --frozen-lockfile --filter @oj-labs/queuelens... --filter @oj-labs/example-queue-integration...
COPY packages/shared packages/shared
COPY packages/queuelens packages/queuelens
COPY examples/queue-integration examples/queue-integration
RUN pnpm --filter @oj-labs/shared build && pnpm --filter @oj-labs/queuelens build
# Self-contained production install of the server package.
RUN pnpm --filter @oj-labs/queuelens deploy --prod /out \
 && cd /out && npm install --omit=dev --no-save bullmq@5 ioredis@5 pg@8

FROM node:22.12-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out /app
COPY packages/queuelens/docker/queuelens.config.json /app/queuelens.config.json
USER node
EXPOSE 9300
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://127.0.0.1:9300/healthz || exit 1
CMD ["node", "dist/cli.js", "start", "--host", "0.0.0.0"]

# Demo producer + worker used by docker-compose's "queuelens" profile.
FROM node:22.12-alpine AS demo
WORKDIR /repo
COPY --from=build /repo /repo
USER node
CMD ["sh", "-c", "node --import tsx examples/queue-integration/src/worker.ts & node --import tsx examples/queue-integration/src/producer.ts"]
