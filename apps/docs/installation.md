# Installation

Requirements: **Node.js 22 or newer** (22 and 24 are the current LTS releases). MigrateGuard's SQLite inspection uses Node's built-in `node:sqlite`, available from Node 22.5.

## CLIs

Run them without installing, or add them as dev dependencies so the version is pinned:

```bash
npm install --save-dev @oj-labs/migrateguard @oj-labs/project-doctor @oj-labs/webhooklab
npx migrateguard check
```

Once installed locally, the short binary names (`migrateguard`, `webhooklab`, `queuelens`, `project-doctor`) resolve to the OJ Labs packages.

## Libraries

```bash
npm install @oj-labs/permissionkit
```

PermissionKit has no runtime dependencies and ships ESM, CommonJS and TypeScript declarations. Framework integrations are subpath exports: `@oj-labs/permissionkit/express`, `/fastify`, `/nestjs`.

## Optional drivers

Database and queue drivers are optional peer dependencies. Install only what you use:

| Feature                                 | Install                |
| --------------------------------------- | ---------------------- |
| MigrateGuard live PostgreSQL inspection | `pg`                   |
| MigrateGuard live MySQL inspection      | `mysql2`               |
| QueueLens with BullMQ                   | `bullmq` and `ioredis` |
| QueueLens persistent metrics            | `pg`                   |

QueueLens supports BullMQ 5 and 6 (`bullmq@^5 || ^6`) with ioredis 5 or 6. BullMQ 5 installs ioredis itself; BullMQ 6 does not, so add it explicitly: `npm install bullmq ioredis`.

## Docker

QueueLens ships a Dockerfile, and the repository has a Compose file that runs Redis, PostgreSQL, MySQL, QueueLens and a demo workload:

```bash
docker compose --profile queuelens up -d
```

## From source

```bash
git clone https://github.com/oj-labs-hq/oj-labs.git
cd oj-labs
corepack enable
pnpm install
pnpm build
node packages/migrateguard/dist/cli.js --help
```

To use a local build in another project: `npm install /path/to/oj-labs/packages/permissionkit`.
