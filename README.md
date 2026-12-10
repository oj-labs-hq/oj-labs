<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/oj-labs-mark-on-dark.svg" />
  <img src="docs/assets/brand/oj-labs-mark.svg" width="104" alt="OJ Labs logo" />
</picture>

# OJ Labs

**Tools that make developers more productive.**

Open-source utilities, SDKs, libraries and infrastructure built to simplify modern software development.

[![CI](https://github.com/oj-labs-hq/oj-labs/actions/workflows/ci.yml/badge.svg)](https://github.com/oj-labs-hq/oj-labs/actions/workflows/ci.yml)
[![Security](https://github.com/oj-labs-hq/oj-labs/actions/workflows/security.yml/badge.svg)](https://github.com/oj-labs-hq/oj-labs/actions/workflows/security.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f766e.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.base.json)
[![Docs](https://img.shields.io/badge/docs-VitePress-0f766e.svg)](apps/docs)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-0f766e.svg)](CONTRIBUTING.md)

[Getting started](apps/docs/getting-started.md) · [Documentation](apps/docs) · [Examples](examples) · [Contributing](CONTRIBUTING.md)

</div>

---

OJ Labs is an independent open-source engineering initiative that builds practical, reliable, developer-first tools. Each one removes a specific piece of repetitive or risky engineering work, works locally without accounts or cloud dependencies, and is honest about what it can and cannot know.

The five tools are **independent**: install the one you need, and nothing else comes with it.

## Products

<table>
<tr>
<td width="50%" valign="top">

### 🛡️ MigrateGuard

**Catch dangerous database migrations before production.**

Static analysis for PostgreSQL, MySQL and SQLite migrations: data loss, long locks, table rewrites, backward-incompatible renames, missing FK indexes, ordering mistakes. Read-only live schema inspection, CI annotations and SARIF output.

```bash
npx @oj-labs/migrateguard check
```

[Docs](apps/docs/migrateguard/index.md) · [Package](packages/migrateguard)

</td>
<td width="50%" valign="top">

### 🪝 WebhookLab

**Debug and test webhooks locally.**

Capture, inspect, search, forward, compare and replay webhook requests byte for byte, verify and generate signatures for Stripe, GitHub, Paystack, Shopify, Slack and Standard Webhooks, with a live dashboard.

```bash
npx @oj-labs/webhooklab listen --forward http://localhost:3000/api/webhooks
```

[Docs](apps/docs/webhooklab/index.md) · [Package](packages/webhooklab)

</td>
</tr>
<tr>
<td valign="top">

### 🔐 PermissionKit

**Build secure authorization systems.**

A deny-by-default engine: RBAC with inheritance, policies and conditions, explicit denies, resource-scoped and tenant-scoped roles, safe caching, audit hooks. Express, Fastify and NestJS integrations; zero runtime dependencies.

```bash
npm install @oj-labs/permissionkit
```

[Docs](apps/docs/permissionkit/index.md) · [Package](packages/permissionkit)

</td>
<td valign="top">

### 📊 QueueLens

**Monitor background jobs.**

Self-hosted observability for BullMQ: queues, workers, failed jobs with stack traces, confirmed retries, throughput and p95 processing time, alerts, multiple apps, with payloads hidden by default.

```bash
npx @oj-labs/queuelens start --redis redis://localhost:6379
```

[Docs](apps/docs/queuelens/index.md) · [Package](packages/queuelens)

</td>
</tr>
<tr>
<td valign="top" colspan="2">

### 🩺 Project Doctor

**Diagnose application projects.**

Detects your stack and checks dependencies, environment variables, secrets, TypeScript, linting, git, Docker, CI/CD and deployment readiness, with a deterministic health score and safe, previewed, backed-up fixes.

```bash
npx @oj-labs/project-doctor check
```

[Docs](apps/docs/project-doctor/index.md) · [Package](packages/project-doctor)

</td>
</tr>
</table>

> [!IMPORTANT]
> Use the `@oj-labs/` scope. The unscoped npm names `queuelens` and `project-doctor` belong to unrelated packages. All five are published on npm with [provenance](https://docs.npmjs.com/generating-provenance-statements): [migrateguard](https://www.npmjs.com/package/@oj-labs/migrateguard) · [webhooklab](https://www.npmjs.com/package/@oj-labs/webhooklab) · [permissionkit](https://www.npmjs.com/package/@oj-labs/permissionkit) · [queuelens](https://www.npmjs.com/package/@oj-labs/queuelens) · [project-doctor](https://www.npmjs.com/package/@oj-labs/project-doctor).

## Screenshots

All screenshots are captured from the running tools by [`scripts/screenshots/capture.mjs`](scripts/screenshots/capture.mjs).

<table>
<tr>
<td width="50%"><b>MigrateGuard</b> · terminal<br/><img src="docs/assets/screenshots/migrateguard-terminal.png" alt="MigrateGuard terminal output" /></td>
<td width="50%"><b>Project Doctor</b> · terminal<br/><img src="docs/assets/screenshots/project-doctor-terminal.png" alt="Project Doctor terminal output" /></td>
</tr>
<tr>
<td><b>WebhookLab</b> · dashboard<br/><img src="docs/assets/screenshots/webhooklab-dashboard.png" alt="WebhookLab dashboard" /></td>
<td><b>QueueLens</b> · dashboard (demo mode)<br/><img src="docs/assets/screenshots/queuelens-dashboard.png" alt="QueueLens dashboard" /></td>
</tr>
<tr>
<td colspan="2"><b>PermissionKit</b> · playground (the real engine running in the browser)<br/><img src="docs/assets/screenshots/permissionkit-playground.png" alt="PermissionKit playground" /></td>
</tr>
</table>

## Installation

**Requirements:** Node.js 22.12+ (24 recommended); Node.js 22.18+ and pnpm 9 for development.

```bash
git clone https://github.com/oj-labs-hq/oj-labs.git
cd oj-labs
corepack enable
pnpm install
pnpm build
```

Run any CLI from the build, e.g. `node packages/migrateguard/dist/cli.js --help`, or install a package into another project with `npm install /path/to/oj-labs/packages/permissionkit`. Once published: `npm install -D @oj-labs/migrateguard`.

## Quick start

```bash
# Check migrations (detects Prisma, Supabase, Drizzle, plain SQL)
npx @oj-labs/migrateguard init && npx @oj-labs/migrateguard check

# Explore QueueLens without Redis
npx @oj-labs/queuelens start --demo

# Diagnose a project and apply safe fixes
npx @oj-labs/project-doctor check --fix
```

```ts
import { createPermissionEngine, isOwner } from "@oj-labs/permissionkit";

const permissions = createPermissionEngine({
  roles: {
    viewer: ["posts.read"],
    author: { permissions: ["posts.create"], inherits: ["viewer"] },
  },
  policies: [{ name: "edit-own-posts", action: "posts.update", condition: isOwner("authorId") }],
});

await permissions.can({
  subject: { id: "u1", roles: ["author"] },
  action: "posts.update",
  resource: { authorId: "u1" },
}); // true
```

## Architecture

```mermaid
flowchart LR
  OJ["OJ Labs monorepo<br/>pnpm + Turborepo"]
  OJ --> MG["MigrateGuard<br/>SQL parser · rules · read-only DB adapters"]
  OJ --> WL["WebhookLab<br/>capture · replay · signatures · dashboard"]
  OJ --> PK["PermissionKit<br/>engine · stores · framework integrations"]
  OJ --> QL["QueueLens<br/>BullMQ adapter · metrics · alerts · dashboard"]
  OJ --> PD["Project Doctor<br/>analyzers · scoring · safe fixes"]
  S["shared · logger<br/>(bundled at build time)"] -.-> MG & WL & QL & PD
```

- Each product has a pure core (parser, engine, analyzers) behind small interfaces, with adapters at the edges: databases, queues, frameworks, reporters.
- Internal utilities are bundled into each product, so packages have no dependency on each other.
- Extension points have contract tests: MigrateGuard rules and DB adapters, Project Doctor analyzers, QueueLens queue adapters, PermissionKit role stores.

More in [Architecture](apps/docs/architecture.md).

## Technology

TypeScript (strict) · Node.js 22+ · pnpm workspaces · Turborepo · tsup · Vitest · React + Vite (dashboards and playground) · VitePress (docs) · Commander · Zod · ws · BullMQ · PGlite and `node:sqlite` for real-database tests · GitHub Actions · Changesets.

## Quality

- Unit, integration, CLI, security and adapter contract tests per package; performance benchmarks for the PermissionKit engine, MigrateGuard analyser and Project Doctor scanner (`pnpm --filter <pkg> bench`).
- PostgreSQL tests run against real PostgreSQL via PGlite, SQLite against `node:sqlite`, and Redis/MySQL tests against real services in CI. They are skipped (never mocked) when a service is unavailable.
- CI runs lint, format, type checks and tests on Linux, Windows and macOS, plus integration tests, docs build, dependency review, `pnpm audit`, CodeQL and gitleaks.

## Documentation

The documentation site lives in [`apps/docs`](apps/docs) (`pnpm docs:dev`): installation, quick starts, CLI and API references, configuration, examples, error codes, troubleshooting and security for every product. A [playground](apps/playground) runs PermissionKit and MigrateGuard in the browser (`pnpm --filter @oj-labs/playground dev`).

## Contributing

You can work on one tool without learning the whole monorepo:

```bash
pnpm --filter @oj-labs/webhooklab... build
pnpm --filter @oj-labs/webhooklab test
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, conventions, and how to add rules, analyzers, adapters and integrations. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Roadmap

These are plans, not promises:

- Publish the five packages to npm under `@oj-labs` and a QueueLens container image.
- MigrateGuard: more PostgreSQL forms (`ALTER TYPE … ADD VALUE` in transactions, partitioning), SQL Server adapter, ORM-specific migration formats.
- WebhookLab: provider-specific event schemas and validation, HAR export.
- PermissionKit: policy testing utilities and a decision-explanation API for admin UIs.
- QueueLens: additional queue adapters (e.g. Postgres-backed queues) and per-job-name analytics.
- Project Doctor: more ecosystems (Rust, Java/Kotlin) and monorepo-wide reports.

## License

[MIT](LICENSE) © Samuel Ojo and OJ Labs contributors.

## Maintainer

OJ Labs is founded and maintained by **Samuel Ojo**. See [AUTHORS.md](AUTHORS.md).
