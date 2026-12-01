# Custom rules and programmatic API

## Custom rules

Teams encode their own conventions as rules without forking. A rule module exports a rule (or an array of rules) as `default`:

```js
// tools/migration-rules.mjs
export default {
  id: "ACME001",
  name: "require-table-comment",
  title: "New tables must be documented",
  severity: "warning",
  confidence: "confirmed",
  explanation: "Our data catalogue is generated from table comments.",
  impact: "The table will be missing from the data catalogue.",
  remediation: "Add COMMENT ON TABLE <name> IS '...';",
  check(ctx) {
    for (const s of ctx.migration.statements) {
      if (
        s.ast.kind === "create_table" &&
        !ctx.migration.statements.some((x) => /COMMENT\s+ON\s+TABLE/i.test(x.text))
      ) {
        ctx.report(s, { message: `Table "${s.ast.table}" has no COMMENT ON TABLE.` });
      }
    }
  },
};
```

Register it with `"customRules": ["./tools/migration-rules.mjs"]`. In TypeScript, wrap the rule in `defineRule()` from `@oj-labs/migrateguard` for type checking.

Rule ids must be upper-case and must not collide with built-in ids. Invalid rules fail with `MG_CUSTOM_RULE_INVALID` and say what is wrong.

### The rule context

| Member                                                                            | Description                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.dialect`                                                                     | `postgres`, `mysql` or `sqlite`                                                                                                                                                                                                                                                                                   |
| `ctx.migration.statements`                                                        | `{ ast, text }[]`: `ast.kind` is one of `create_table`, `alter_table`, `drop_table`, `truncate`, `create_index`, `drop_index`, `rename_table`, `update`, `delete`, `insert`, `drop_schema`, `drop_other`, `transaction`, `set`, `alter_type`, `create_other`, `unknown`. Every AST node has `line` and `endLine`. |
| `ctx.schemaBefore`                                                                | `SchemaModel` before this migration: `hasTable`, `table(name)`, `hasColumn`, `hasCoveringIndex`                                                                                                                                                                                                                   |
| `ctx.isNewTable(table, line)`                                                     | True if the table was created earlier in this migration (or by another pending migration)                                                                                                                                                                                                                         |
| `ctx.isSmallTable(table)`                                                         | True when database statistics show fewer rows than `smallTableRows`                                                                                                                                                                                                                                               |
| `ctx.report(statement, { message, severity?, confidence?, remediation?, line? })` | Record a finding                                                                                                                                                                                                                                                                                                  |

Use `migrateguard inspect file.sql --ast` to see the AST of real migrations.

## Programmatic API

```ts
import { analyzeSql, analyzeMigrations, runCheck, formatPretty } from "@oj-labs/migrateguard";

// One SQL string, no schema context
const findings = await analyzeSql(sql, { dialect: "mysql" });

// Same as the CLI, including config loading and optional database
const { result } = await runCheck({ cwd: "/path/to/project", environment: "production" });
console.log(formatPretty(result));
```

| Export                                                                                         | Purpose                                       |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `analyzeSql(sql, options)`                                                                     | Analyse a string                              |
| `analyzeMigrations({ dialect, migrations, rules?, ruleSettings?, databaseSchema?, history? })` | Analyse `MigrationFile[]` with full control   |
| `runCheck(options)`                                                                            | Load config, discover files, connect, analyse |
| `discoverMigrations`, `extractVersion`, `compareVersions`                                      | File discovery helpers                        |
| `tokenize`, `splitStatements`, `parseMigration`                                                | SQL parsing                                   |
| `compareSchemas`                                                                               | Schema drift comparison                       |
| `PostgresAdapter`, `MysqlAdapter`, `SqliteAdapter`, `connect(url, dialect)`                    | Read-only database adapters                   |
| `formatPretty`, `formatJson`, `formatMarkdown`, `formatSarif`, `formatGithub`                  | Reporters                                     |
| `builtinRules`, `defineRule`, `loadCustomRules`                                                | Rules                                         |

`@oj-labs/migrateguard/browser` exports the parser, rules and `analyzeSql` without Node built-ins, for browsers and editor extensions.
