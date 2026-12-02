<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark-on-dark.svg" />
    <img src="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark.svg" width="56" alt="OJ Labs" />
  </picture>
</p>

# MigrateGuard

**Catch dangerous database migrations before they reach production.**

MigrateGuard statically analyses SQL migrations for PostgreSQL, MySQL and SQLite: destructive changes, long locks, table rewrites, backward-incompatible renames, missing foreign-key indexes, ordering mistakes and engine-specific syntax errors. It uses its own SQL tokenizer and DDL parser (strings, comments, dollar quoting, trigger bodies and `DELIMITER` are handled correctly) rather than regular expressions over raw text.

```
MigrateGuard · postgres

Analysed 3 migrations in 18ms.

Found 2 issues:

migrations/20240201000000_add_published.sql
  WARNING   MG010:3  Index "posts_published_at_idx" on "posts" is built without CONCURRENTLY. (heuristic)
            Fix: Use CREATE INDEX CONCURRENTLY in its own migration that does not run inside a transaction.

migrations/20240301000000_cleanup.sql
  CRITICAL  MG001:2  Dropping column "users.legacy_code" without a data preservation strategy.
            Fix: Use an expand/contract rollout ...

1 critical · 1 warning
Result: FAILED (threshold: error)
```

## Install

```bash
npx @oj-labs/migrateguard init     # creates migrateguard.config.json (detects Prisma, Supabase, Drizzle, …)
npx @oj-labs/migrateguard check
```

## Commands

| Command                              | What it does                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| `init [--dialect] [--github-action]` | Create a config file (and optionally a GitHub Actions workflow)               |
| `check [files...]`                   | Analyse migrations; exit 1 when findings reach `failOn`                       |
| `check --environment production`     | Apply an `environments.production` block (e.g. stricter threshold, live DB)   |
| `check --since origin/main`          | Only analyse migrations changed on the branch                                 |
| `check --ci`                         | No colour or spinner; GitHub annotations inside GitHub Actions                |
| `inspect <file> [--ast]`             | Analyse one file in isolation, or print its parsed statements                 |
| `report [-f markdown\|json\|sarif]`  | Write a report without failing the build                                      |
| `config [--environment]`             | Validate and print the effective configuration                                |
| `rules [id]`                         | List rules or explain one                                                     |
| `history`                            | Compare files with the database's migration history (read-only)               |
| `diff`                               | Compare the schema your migrations produce with the live database (read-only) |

Output formats: `pretty`, `json`, `markdown`, `sarif` (GitHub code scanning), `github` (workflow annotations).

## Safety

- MigrateGuard **never executes migrations**.
- Database connections are read-only at the session level (`default_transaction_read_only` / `SET SESSION TRANSACTION READ ONLY` / SQLite `readOnly`).
- Connection URLs come from environment variables, never the config file, and passwords are redacted from every error.
- Each finding says whether it is **confirmed** (the statement certainly does this) or **heuristic** (it depends on table size, traffic or deploy order).

## Rules

`MG001` drop column · `MG002` drop table · `MG003` truncate · `MG004` UPDATE/DELETE without WHERE · `MG005` rename column · `MG006` rename table · `MG007` column type change · `MG008` NOT NULL without default · `MG009` SET NOT NULL scan · `MG010` index without CONCURRENTLY · `MG011` drop index without CONCURRENTLY · `MG012` table rewrite · `MG013` FK validation lock · `MG014` UNIQUE/CHECK validation lock · `MG015` drop schema/database · `MG016` CASCADE · `MG017` DDL mixed with backfills · `MG018` CONCURRENTLY inside a transaction · `MG019` unknown table/column (ordering) · `MG020` duplicate or out-of-order versions · `MG021` foreign key without index · `MG022` statement not analysed · `MG023` SQL syntax error · `MG024` dialect incompatibility · `MG025` missing lock_timeout · `MG026` history drift.

Run `migrateguard rules MG007` for the explanation, impact and fix for any rule. Suppress a finding inline with a reason:

```sql
-- migrateguard-disable-next-line MG001 -- data archived in OPS-142
ALTER TABLE users DROP COLUMN legacy_code;
```

## Configuration

```json
{
  "dialect": "postgres",
  "migrations": ["migrations/**/*.sql"],
  "failOn": "error",
  "rules": { "MG025": "off", "MG010": "error" },
  "assumeExistingTables": ["auth.users"],
  "customRules": ["./tools/migration-rules.mjs"],
  "environments": {
    "production": {
      "failOn": "warning",
      "database": { "urlEnv": "DATABASE_URL", "required": true }
    }
  }
}
```

With a database configured, MigrateGuard reads the live schema, row estimates and migration history (Prisma, Knex, Flyway, golang-migrate/Rails, Sequelize, TypeORM/Laravel, goose, Kysely), analyses only **pending** migrations, and skips lock warnings for tables below `smallTableRows`.

## Programmatic API

```ts
import { analyzeSql, runCheck, defineRule } from "@oj-labs/migrateguard";

const findings = await analyzeSql("ALTER TABLE users DROP COLUMN email;", { dialect: "postgres" });
const { result } = await runCheck({ cwd: process.cwd(), environment: "production" });
```

A browser-safe entry (`@oj-labs/migrateguard/browser`) exposes the parser and rules without filesystem or database code.

## CI

```yaml
- name: Check database migrations
  run: npx --yes @oj-labs/migrateguard check --ci --since origin/${{ github.base_ref }}
```

Full documentation: [`apps/docs/migrateguard`](../../apps/docs/migrateguard/index.md). License: MIT.
