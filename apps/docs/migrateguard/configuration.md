# MigrateGuard configuration

MigrateGuard reads `migrateguard.config.json`, `.migrateguardrc.json` or `.migrateguardrc` from the project directory (or `--config <path>`). Without a file, defaults are used. Unknown keys are rejected so typos never silently disable a check.

```json
{
  "dialect": "postgres",
  "migrations": ["migrations/**/*.sql"],
  "ignore": ["migrations/archive/**"],
  "includeDown": false,
  "failOn": "error",
  "rules": { "MG025": "off", "drop-column": "error" },
  "customRules": ["./tools/migration-rules.mjs"],
  "baseline": "20240101000000",
  "assumeExistingTables": ["auth.users"],
  "smallTableRows": 10000,
  "database": { "urlEnv": "DATABASE_URL", "historyTable": "knex_migrations", "required": false },
  "environments": {
    "production": { "failOn": "warning", "database": { "required": true } }
  }
}
```

| Key                     | Default          | Description                                                                                                                                               |
| ----------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dialect`               | `postgres`       | `postgres`, `mysql` or `sqlite`                                                                                                                           |
| `migrations`            | common locations | Globs relative to the project                                                                                                                             |
| `ignore`                | `[]`             | Globs to skip                                                                                                                                             |
| `includeDown`           | `false`          | Analyse down/rollback migrations too                                                                                                                      |
| `failOn`                | `error`          | Minimum severity that fails `check`                                                                                                                       |
| `rules`                 | `{}`             | Per-rule severity override or `"off"`, keyed by id (`MG010`) or name (`create-index-non-concurrently`)                                                    |
| `customRules`           | `[]`             | JavaScript modules exporting rules (see [API](./api))                                                                                                     |
| `baseline`              | —                | Migrations with version ≤ baseline are replayed for context but not analysed. Use it to adopt MigrateGuard on an existing project without fixing history. |
| `assumeExistingTables`  | `[]`             | Tables created outside migrations (extensions, other services), so MG019 does not flag them                                                               |
| `smallTableRows`        | `10000`          | With database statistics, tables below this row estimate skip lock-related warnings                                                                       |
| `database.urlEnv`       | `DATABASE_URL`   | **Name** of the environment variable holding the URL                                                                                                      |
| `database.historyTable` | auto             | Migration history table, if your tool uses a custom name                                                                                                  |
| `database.required`     | `false`          | Fail instead of skipping when the variable is unset                                                                                                       |
| `environments.<name>`   | —                | Overrides for `failOn`, `rules`, `baseline` and `database`, applied with `--environment <name>`                                                           |

## Inline suppressions

```sql
-- migrateguard-disable-next-line MG001 -- data copied to users_archive (OPS-142)
ALTER TABLE users DROP COLUMN legacy_code;

-- migrateguard-disable MG010, MG025  (whole file)
```

Write the reason in the same comment: reviewers see it in the diff. A bare `migrateguard-disable-next-line` without ids suppresses every rule for that statement, so name the rules whenever you can.
