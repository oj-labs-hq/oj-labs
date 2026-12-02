# Examples and integrations

Every example in [`examples/`](https://github.com/oj-labs-hq/oj-labs/tree/main/examples) is runnable and has tests that run in CI.

| Example             | Shows                                                                                                                              | Real services needed                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `express`           | PermissionKit middleware with roles and ownership; Stripe signature verification on the raw body                                   | none                                                                 |
| `fastify`           | Multi-tenant PermissionKit with a role store and tenant-scoped roles                                                               | none                                                                 |
| `nestjs`            | `@RequirePermission` decorator with a global guard                                                                                 | none                                                                 |
| `nextjs`            | App Router route handler verifying Stripe webhooks                                                                                 | none for the tests (Next.js itself is not installed in the monorepo) |
| `postgres`          | MigrateGuard on PostgreSQL migrations; migrations applied to an embedded PostgreSQL (PGlite) and compared with the replayed schema | none (optional live database)                                        |
| `mysql`             | MigrateGuard on MySQL migrations                                                                                                   | live-inspection test runs only with `MYSQL_URL`                      |
| `queue-integration` | BullMQ producer and workers observed by QueueLens                                                                                  | Redis (`REDIS_URL`); skipped without it                              |

Tests that need a real service are **skipped, not faked**, when the service is unavailable. CI provides Redis, PostgreSQL and MySQL.

```bash
docker compose up -d redis postgres mysql
pnpm --filter "./examples/*" test
```
