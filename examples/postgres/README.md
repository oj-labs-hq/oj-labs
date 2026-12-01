# PostgreSQL example

Two safe migrations in `migrations/` and one intentionally risky migration in `pending/`.

```bash
pnpm --filter @oj-labs/example-postgres check
# → PASS

cp pending/20250301000000_risky_change.sql migrations/
pnpm --filter @oj-labs/example-postgres check
# → FAILED: MG001 drop column, MG007 type change, MG008 NOT NULL without default, MG013 FK validation
```

With a live database, MigrateGuard reads the schema and migration history **read-only** and analyses only pending migrations:

```bash
docker compose up -d postgres        # from the repository root
DATABASE_URL=postgres://oj:oj@localhost:5432/oj pnpm --filter @oj-labs/example-postgres check:production
```

The tests apply the migrations to an embedded PostgreSQL (PGlite) and confirm that the schema MigrateGuard builds by replaying the files matches the real database.
