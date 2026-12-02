# Contributing to OJ Labs

Thanks for helping. You do **not** need to understand the whole monorepo to contribute: each tool is an independent package with its own source, tests and README.

## Development setup

Requirements: Node.js 20.11+ (22 recommended), pnpm 9 (`corepack enable`), git. Docker is optional and only needed for integration tests against Redis, PostgreSQL and MySQL.

```bash
git clone https://github.com/oj-labs-hq/oj-labs.git
cd oj-labs
pnpm install
pnpm build
pnpm test
```

## Repository layout

| Path                                 | What it is                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| `packages/permissionkit`             | Authorization engine (no runtime dependencies; runs in browsers too)                 |
| `packages/migrateguard`              | Migration analyser: `src/sql` (lexer/parser), `src/rules`, `src/adapters`, `src/cli` |
| `packages/webhooklab`                | Webhook capture server, CLI and `dashboard/` (React)                                 |
| `packages/queuelens`                 | Queue observability server, adapters, CLI and `dashboard/` (React)                   |
| `packages/project-doctor`            | Diagnostics CLI: `src/analyzers` is the plugin set                                   |
| `packages/shared`, `packages/logger` | Small internal utilities, bundled into each product at build time                    |
| `apps/docs`                          | VitePress documentation site                                                         |
| `apps/playground`                    | Browser playground (PermissionKit and MigrateGuard running client-side)              |
| `examples/*`                         | Runnable integrations; each has tests                                                |

Internal packages (`shared`, `logger`) are bundled into the products by tsup, so a user installing one tool never installs the others.

## Working on one product

Use pnpm filters. `...` includes the package's workspace dependencies:

```bash
pnpm --filter @oj-labs/migrateguard... build
pnpm --filter @oj-labs/migrateguard test
pnpm --filter @oj-labs/migrateguard exec vitest          # watch mode
pnpm --filter @oj-labs/webhooklab dev:dashboard          # dashboard with hot reload (proxies to a running `webhooklab listen`)
```

Run a CLI from source after building: `node packages/migrateguard/dist/cli.js check --cwd path/to/project`.

## Tests

- Unit and integration tests use Vitest and live in each package's `test/` directory.
- PostgreSQL tests use [PGlite](https://github.com/electric-sql/pglite) (real PostgreSQL compiled to WASM), so they run without Docker.
- SQLite tests use Node's built-in `node:sqlite`.
- Tests that need Redis or MySQL run when `REDIS_URL` / `MYSQL_URL` are set and are **skipped, never mocked**, otherwise:

  ```bash
  docker compose up -d redis mysql postgres
  REDIS_URL=redis://localhost:6379 MYSQL_URL=mysql://oj:oj@localhost:3306/oj DATABASE_URL=postgres://oj:oj@localhost:5432/oj pnpm test
  ```

- CLI tests run the built binary, so `pnpm build` first (Turbo does this automatically for `pnpm test`).

Test behaviour and failure paths, not just the happy path. Security-relevant code (authorization, redaction, auth on dashboards) needs explicit negative tests.

## Coding standards

- TypeScript strict mode; avoid `any` (lint enforces it). Prefer explicit types on public APIs.
- Errors that reach users are `OJError` (or PermissionKit's error classes) with a stable `code` and, where useful, a `hint`.
- Never log or print secrets. Use `redact()` from `@oj-labs/shared` for anything that might contain credentials.
- Comments explain _why_ (edge cases, security decisions), not what the next line does.
- Run `pnpm lint`, `pnpm typecheck` and `pnpm format` before opening a pull request.

## Branches and commits

- Branch from `main`: `feat/migrateguard-mysql-online-ddl`, `fix/webhooklab-replay-headers`, `docs/permissionkit-tenancy`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) with the package as scope: `feat(migrateguard): detect ALTER TYPE ... ADD VALUE in transactions`.
- Add a changeset for any change to a published package: `pnpm changeset`.

## Pull requests

1. Keep PRs focused on one change.
2. Include tests and documentation updates.
3. Fill in the PR template checklist.
4. CI must pass (lint, types, tests on Linux, Windows and macOS, integration tests, docs build).

## Extending the tools

### A MigrateGuard rule

Add a `Rule` to `packages/migrateguard/src/rules/builtin.ts` (or a new file exported from it). A rule gets the parsed statements and the schema _before_ the migration, and calls `ctx.report(statement, { message })`. Pick the next free `MG0xx` id; ids are never reused. Add tests to `test/rules.test.ts` covering a positive case, a negative case, and the "table created in the same migration" case. Document it in `apps/docs/migrateguard/rules.md`.

Teams can also write **custom rules** without forking: see `defineRule` in the MigrateGuard docs.

### A MigrateGuard database adapter

Implement `DatabaseAdapter` (`src/adapters/types.ts`): `inspectSchema`, `migrationHistory`, `serverVersion`, `close`. The adapter **must** put its session into read-only mode before running any query. Add contract tests similar to `test/adapters.test.ts`.

### A Project Doctor analyzer

Implement `Analyzer` (`src/core/types.ts`) in `src/analyzers/`, register it in `src/analyzers/index.ts`, and use stable ids (`PD-<AREA>-<NNN>`). Read files only through `ProjectContext` (it is bounded and cached). Offer a `fix` only if it is safe and reviewable; mark behaviour-changing fixes `safe: false`. Users can load external analyzers with the `plugins` config option.

### A QueueLens queue adapter

Implement `QueueAdapter` (`src/core/types.ts`). Set `capabilities` honestly, re-read state after every action so `ActionResult.ok` reflects what the backend confirmed, and surface backend outages as `QL_BACKEND_UNAVAILABLE`. Run the adapter contract suite in `test/queuelens.test.ts` against it.

### A PermissionKit integration or store

Framework integrations live in `src/integrations/` and must stay structurally typed (no hard dependency on the framework). Persistence adapters implement `RoleStore` and must pass the contract tests in `test/adapters.test.ts`.

### A WebhookLab signature provider

Add the provider to `src/signatures.ts` (`verify`, `sign`, `detectProvider`) using constant-time comparison, with round-trip and tamper tests in `test/signatures.test.ts`.

## Code of conduct and security

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
