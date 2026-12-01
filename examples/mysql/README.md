# MySQL example

```bash
pnpm --filter @oj-labs/example-mysql check
```

`002_add_description.sql` requests `ALGORITHM=INSTANT`, so MigrateGuard does not raise MG012 (table copy). Remove that clause to see the warning.

The live-inspection test runs only when `MYSQL_URL` is set:

```bash
docker compose up -d mysql
MYSQL_URL=mysql://oj:oj@localhost:3306/oj pnpm --filter @oj-labs/example-mysql test
```
