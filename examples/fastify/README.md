# Fastify example (multi-tenant)

An invoicing API where:

- roles are loaded from a `RoleStore` (in-memory here; use `SqlRoleStore` with PostgreSQL, MySQL or SQLite in production),
- role assignments are **tenant-scoped** (`bob` is a member in `acme` but an accountant in `globex`),
- `multiTenant: true` makes PermissionKit deny any request for a resource in another tenant,
- an ownership policy controls who may void an invoice.

```bash
pnpm --filter @oj-labs/example-fastify start
curl -H 'x-user: alice' -H 'x-tenant: acme' http://localhost:3001/invoices/inv_1
pnpm --filter @oj-labs/example-fastify test
```
