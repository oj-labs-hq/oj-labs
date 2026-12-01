# MigrateGuard troubleshooting

**"MG019 unknown table" for a table that exists.**
The table was created outside your migration files (an extension, another service, or a migration before you adopted the tool). Add it to `assumeExistingTables`, set a `baseline`, or connect a database so the live schema is used.

**Lots of lock warnings on tables you know are tiny.**
Connect a database (`DATABASE_URL`), and run `ANALYZE` if statistics are missing. Tables below `smallTableRows` then skip MG009–MG014 and MG025. Or lower specific rules: `"rules": { "MG010": "info" }`.

**Old migrations produce findings.**
Set `baseline` to your latest deployed version, use `check --since origin/main` in CI, or connect a database so only pending migrations are analysed.

**MG022 "statement not analysed".**
Informational: MigrateGuard does not model that statement (functions, triggers, `VACUUM`, `GRANT`…). It still splits and tokenizes it correctly. Review it by hand, or write a custom rule if the pattern recurs.

**MG023 syntax error at a line that looks fine.**
The real problem usually starts earlier: an unterminated string, a `$$` without a closing `$$`, or an unclosed `/*`. The error points at where the unterminated token _starts_.

**`MG_DRIVER_MISSING`.**
Live inspection needs the driver: `npm install -D pg` (PostgreSQL) or `mysql2` (MySQL). SQLite uses Node's built-in `node:sqlite`, which needs Node 22.5+.

**`MG_DB_CONNECTION_FAILED` (exit code 3).**
Check network access and the URL in the configured environment variable. The password is never printed, so verify the variable itself.

**`MG_DB_DIALECT_MISMATCH`.**
The URL scheme (`postgres://`, `mysql://`, `sqlite:`/`file:`) does not match `dialect` in the config.

**`--since` fails in CI with "Could not list changes".**
Shallow clones do not contain the base branch. Use `actions/checkout` with `fetch-depth: 0`.
