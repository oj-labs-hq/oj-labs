# Contributing

Contributions are welcome, from typo fixes to new adapters. The full guide lives in [CONTRIBUTING.md](https://github.com/oj-labs-hq/oj-labs/blob/main/CONTRIBUTING.md). The short version:

```bash
git clone https://github.com/oj-labs-hq/oj-labs.git
cd oj-labs && corepack enable && pnpm install
pnpm --filter @oj-labs/migrateguard... build      # one product and its internal dependencies
pnpm --filter @oj-labs/migrateguard test
```

- You can work on one product without understanding the rest of the monorepo.
- Tests use real engines: PGlite for PostgreSQL, `node:sqlite` for SQLite, and Redis/MySQL when available. Tests needing unavailable services are skipped, never mocked.
- Use Conventional Commits with the package as scope, and add a changeset (`pnpm changeset`) for published packages.
- Extension points: MigrateGuard rules and database adapters, Project Doctor analyzers, QueueLens queue adapters, PermissionKit stores and integrations, WebhookLab signature providers.
