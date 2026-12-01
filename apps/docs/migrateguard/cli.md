# MigrateGuard CLI

```
migrateguard [global options] <command>
```

Global options: `-C, --cwd <dir>` (project directory), `--no-color`, `-q, --quiet` (result line only), `--verbose` (explanations, impact and info findings), `-v, --version`, `-h, --help`.

## `init`

Create `migrateguard.config.json`.

| Option                                    | Description                                     |
| ----------------------------------------- | ----------------------------------------------- |
| `-d, --dialect <postgres\|mysql\|sqlite>` | Override detection                              |
| `-m, --migrations <glob...>`              | Override detected migration globs               |
| `--github-action`                         | Also write `.github/workflows/migrateguard.yml` |
| `-f, --force`                             | Overwrite existing files                        |

## `check [files...]`

Analyse migrations. When files are given, only those are analysed; all others are still replayed so the schema is known.

| Option                                                 | Description                                                                       |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `-e, --environment <name>`                             | Apply `environments.<name>` from the config                                       |
| `--ci`                                                 | No colour or spinner; when `GITHUB_ACTIONS=true`, also print workflow annotations |
| `-f, --format <pretty\|json\|markdown\|sarif\|github>` | Output format (default `pretty`)                                                  |
| `--fail-on <critical\|error\|warning\|info>`           | Override the threshold                                                            |
| `--since <ref>`                                        | Only analyse migrations added or changed since a git ref                          |
| `-c, --config <path>`                                  | Config file path                                                                  |
| `--database` / `--no-database`                         | Require / never use a database connection                                         |
| `-o, --output <file>`                                  | Write the report to a file                                                        |

Without `--database`, MigrateGuard connects only if the configured URL environment variable (default `DATABASE_URL`) is set.

## `inspect <file>`

Analyse one SQL file in isolation: every table it references but does not create is assumed to exist and contain data. `--ast` prints the parsed statements as JSON, which helps when writing custom rules. `-d` sets the dialect, `-f` the format.

## `report`

Same analysis as `check`, but defaults to Markdown, writes with `-o`, and exits 0 unless `--strict` is passed. Useful for PR comments.

## `config`

Validate the configuration and print the effective settings (after applying `--environment`), including each rule's effective severity.

## `rules [id]`

List all rules, or show one rule's explanation, impact and fix: `migrateguard rules MG013` or `migrateguard rules foreign-key-validation-lock`.

## `history`

Connect to the database (read-only) and show which migration files are applied or pending, based on the detected history table.

## `diff`

Compare the schema produced by replaying your migrations with the live database: missing tables and columns, nullability differences and foreign keys present on only one side. Exits 1 when they differ. Column types are not compared, because catalogues spell them differently from DDL.

## Machine-readable output

`--format json` produces:

```json
{
  "tool": "migrateguard",
  "schemaVersion": 1,
  "status": "fail",
  "failOn": "error",
  "dialect": "postgres",
  "migrationsAnalyzed": ["migrations/20240301000000_cleanup.sql"],
  "migrationsSkipped": [],
  "findings": [
    {
      "ruleId": "MG001",
      "severity": "critical",
      "confidence": "confirmed",
      "title": "Dropping a column deletes its data",
      "message": "Dropping column \"users.legacy_code\" without a data preservation strategy.",
      "explanation": "…",
      "impact": "…",
      "remediation": "…",
      "docsUrl": "…#mg001",
      "file": "migrations/20240301000000_cleanup.sql",
      "line": 2,
      "endLine": 2,
      "snippet": "ALTER TABLE users DROP COLUMN legacy_code"
    }
  ],
  "summary": { "critical": 1, "error": 0, "warning": 0, "info": 0 },
  "durationMs": 12.3
}
```

`schemaVersion` changes only when the format changes incompatibly.
