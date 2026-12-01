# MigrateGuard

MigrateGuard catches dangerous database migrations before they reach production. It parses your SQL (PostgreSQL, MySQL, SQLite), builds a model of the schema by replaying earlier migrations (or by reading a live database, read-only), and runs safety rules against each migration.

<img class="product-shot" src="/screenshots/migrateguard-terminal.png" alt="MigrateGuard terminal output showing a critical and a warning finding" />

## Quick start

```bash
npx @oj-labs/migrateguard init
npx @oj-labs/migrateguard check
```

`init` looks for `prisma/migrations`, `supabase/migrations`, `db/migrations`, `migrations`, `drizzle` and `database/migrations`, and detects the dialect from `prisma/schema.prisma` or your database driver dependency. It writes `migrateguard.config.json`; it never overwrites an existing config without `--force`.

## What it checks

| Area                 | Examples                                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Data loss            | `DROP COLUMN` (MG001), `DROP TABLE` (MG002), `TRUNCATE` (MG003), `UPDATE`/`DELETE` without `WHERE` (MG004), `DROP SCHEMA` (MG015), `CASCADE` (MG016)                                 |
| Deploy compatibility | column and table renames (MG005, MG006), `NOT NULL` without default (MG008)                                                                                                          |
| Locks and rewrites   | type changes (MG007), `SET NOT NULL` (MG009), indexes without `CONCURRENTLY` (MG010, MG011), table rewrites (MG012), constraint validation (MG013, MG014), no `lock_timeout` (MG025) |
| Correctness          | `CONCURRENTLY` inside a transaction (MG018), unknown tables/columns (MG019), duplicate or out-of-order versions (MG020), dialect-specific syntax (MG024), syntax errors (MG023)      |
| Performance          | foreign keys without an index (MG021)                                                                                                                                                |
| Drift                | applied migrations missing from disk (MG026)                                                                                                                                         |

See the [rule reference](./rules) for every rule's explanation, impact and fix.

## How analysis works

1. **Discovery**: files matching `migrations` globs are sorted by the version in their file or directory name (timestamps, Laravel `2024_01_01_000000_…`, Flyway `V1_2__…`, sequential numbers). Down migrations (`*.down.sql`, Flyway `U…`) are skipped unless `includeDown` is set.
2. **Parsing**: a tokenizer that understands strings, escapes, comments (nested in PostgreSQL), dollar quoting, quoted identifiers, trigger and procedure bodies and MySQL `DELIMITER`, followed by a parser for the DDL and DML forms that matter for safety. Statements it does not model are reported as MG022 (info) so you know they were not checked.
3. **Schema model**: earlier migrations are replayed to know which tables and indexes exist. With a database, the live schema and row estimates are used instead, and already-applied migrations are skipped.
4. **Rules** run per migration, with access to the schema _before_ that migration.

Tables created earlier in the same file, or in another pending migration when the database history is known, are treated as empty: locking warnings don't apply to them.

## Confirmed vs heuristic

Every finding has a `confidence`:

- **confirmed**: the statement certainly has this effect (e.g. `DROP COLUMN` deletes data).
- **heuristic**: the risk depends on facts MigrateGuard cannot fully know (table size, traffic, deploy order). Connect a database to reduce false positives: tables under `smallTableRows` (default 10,000 estimated rows) skip lock warnings.

## Results and exit codes

| Result             | Meaning                                                     | Exit code |
| ------------------ | ----------------------------------------------------------- | --------- |
| `PASS`             | no warnings or worse                                        | 0         |
| `REVIEW REQUIRED`  | warnings below the failure threshold                        | 0         |
| `FAILED`           | at least one finding at or above `failOn` (default `error`) | 1         |
| usage/config error | invalid flags or config                                     | 2         |
| unexpected error   | I/O or database connection failure                          | 3         |

## Safety guarantees

- MigrateGuard **never executes migrations** and has no command that writes to a database.
- Database sessions are opened read-only (PostgreSQL `default_transaction_read_only=on` plus `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`, MySQL `SET SESSION TRANSACTION READ ONLY`, SQLite `readOnly: true`). Use a read-only database user anyway.
- Connection URLs are read from environment variables named in the config (`database.urlEnv`), never from the config file, and passwords are redacted from all errors.

Next: [CLI reference](./cli) · [Configuration](./configuration) · [CI/CD](./ci) · [Custom rules & API](./api)
