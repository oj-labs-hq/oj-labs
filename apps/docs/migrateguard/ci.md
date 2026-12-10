# MigrateGuard in CI/CD

## GitHub Actions

`migrateguard init --github-action` writes this workflow:

```yaml
name: Migration safety
on:
  pull_request:
    paths: ["**/*.sql", "migrateguard.config.json"]
permissions:
  contents: read
jobs:
  migrateguard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # needed for --since
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Check database migrations
        run: npx --yes @oj-labs/migrateguard check --ci --since origin/${{ github.base_ref }}
```

With `--ci` inside GitHub Actions, findings appear as annotations on the pull request diff.

### Code scanning (SARIF)

```yaml
- run: npx --yes @oj-labs/migrateguard check --format sarif --output migrateguard.sarif || true
- uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: migrateguard.sarif
```

### Checking against production (read-only)

```yaml
- name: Check pending migrations against production schema
  run: npx --yes @oj-labs/migrateguard check --ci --environment production
  env:
    DATABASE_URL: ${{ secrets.READONLY_DATABASE_URL }}
```

Use a database user that only has `SELECT` on the catalog and history tables.

## Thresholds and exit codes

- `--fail-on warning` blocks merges on any warning; `--fail-on critical` blocks only on data loss.
- Exit code `1` means findings at or above the threshold; `2` is a configuration error; `3` is an internal or connection error. Treat 2 and 3 as pipeline failures too.

## Other CI systems

Any runner with Node 22.12+ works:

```bash
npx --yes @oj-labs/migrateguard check --ci --format json --output migrateguard.json
```
