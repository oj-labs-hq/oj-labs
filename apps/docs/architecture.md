# Architecture

OJ Labs is a pnpm + Turborepo monorepo of **independent products**. Nothing in one product imports another product.

```mermaid
flowchart LR
  subgraph internal["Internal (bundled, never published as dependencies)"]
    shared["@oj-labs/shared<br/>errors · redaction · terminal"]
    logger["@oj-labs/logger<br/>structured, redacting logs"]
  end
  subgraph products["Products (published independently)"]
    MG["MigrateGuard<br/>CLI + library"]
    WL["WebhookLab<br/>CLI + server + dashboard"]
    PK["PermissionKit<br/>library (zero deps)"]
    QL["QueueLens<br/>server + dashboard + SDK"]
    PD["Project Doctor<br/>CLI + library"]
  end
  shared -. bundled .-> MG & WL & QL & PD
  logger -. available .-> products
  apps["apps/docs · apps/playground"] --> MG & PK
  examples["examples/*"] --> PK & WL & MG & QL
```

## Principles

- **Clear boundaries.** Each product owns its implementation. Shared code is limited to genuinely generic utilities (error shape, secret redaction, terminal formatting) and is bundled into each product at build time, so installing one tool never pulls in another.
- **Core separated from infrastructure.** Each product has a pure core (parsers, rules, engines, analyzers) behind small interfaces, with adapters for the outside world:

| Product        | Core                                             | Adapters / edges                                                                                   |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| MigrateGuard   | lexer → splitter → parser → schema model → rules | `DatabaseAdapter` (PostgreSQL, MySQL, SQLite), reporters, CLI                                      |
| WebhookLab     | request store, signature schemes, comparison     | capture server, dashboard server, CLI, React dashboard                                             |
| PermissionKit  | engine (patterns, roles, policies, cache)        | `RoleStore` (memory, SQL), Express/Fastify/NestJS integrations                                     |
| QueueLens      | metrics collector, alert manager, service        | `QueueAdapter` (BullMQ, in-memory), `MetricsStore` (memory, PostgreSQL), HTTP API, React dashboard |
| Project Doctor | context, detection, scoring, fix planner         | `Analyzer` plugins, reporters, CLI                                                                 |

- **Extensibility through contracts**, each with contract tests: MigrateGuard rules and database adapters, PermissionKit role stores and integrations, QueueLens queue adapters, Project Doctor analyzers.
- **Validated configuration.** Every config file is parsed with a strict schema. Unknown keys are errors, and secrets are referenced by environment variable name, never stored in config.

## Builds and releases

- `tsup` builds ESM, CommonJS and type declarations; CLIs are ESM with a shebang. Dashboards are built by Vite into each package's `dist/dashboard`.
- Turborepo caches `build`, `typecheck` and `test` per package (`pnpm --filter <pkg>...` for one product).
- Changesets versions packages independently; publishing is a manual workflow run that uses npm Trusted Publishing, so no npm token is stored.

## Repository map

```
apps/docs            VitePress documentation (this site)
apps/playground      PermissionKit + MigrateGuard running in the browser
packages/<product>   source (src/), tests (test/), benchmarks (bench/)
packages/shared      internal utilities
packages/logger      internal structured logger
examples/*           runnable, tested integrations
docs/assets          screenshots used by the README
scripts/             repository tooling (link checks, package verification, screenshots)
```
