# Persistence

Roles and role assignments are data; conditions and policies are code. PermissionKit stores the data part through a `RoleStore`:

```ts
interface RoleStore {
  listRoles(): Promise<StoredRole[]>;
  saveRole(role: StoredRole): Promise<void>;
  deleteRole(name: string): Promise<void>;
  getAssignments(subjectId: string, tenantId?: string): Promise<RoleAssignment[]>;
  assign(subjectId: string, assignment: RoleAssignment): Promise<void>;
  unassign(subjectId: string, assignment: RoleAssignment): Promise<void>;
}
```

## SQL store

```ts
import { Pool } from "pg";
import { SqlRoleStore, pgExecutor, loadRoles, withStoredAssignments } from "@oj-labs/permissionkit";

const store = new SqlRoleStore({ dialect: "postgres", executor: pgExecutor(new Pool()) });
await store.migrate(); // or run store.schema() through your migration tool

await loadRoles(engine, store); // atomic: invalid stored roles leave the engine unchanged

// per request
const subject = await withStoredAssignments(store, { id: user.id, tenantId: req.tenant });
await engine.can({ subject, action: "invoices.read" });
```

| Dialect    | Executor                                                            |
| ---------- | ------------------------------------------------------------------- |
| PostgreSQL | `pgExecutor(pool)` (`pg` Pool/Client, or PGlite)                    |
| MySQL      | `mysqlExecutor(pool)` (`mysql2/promise`)                            |
| SQLite     | `sqliteExecutor(db)` (`node:sqlite` DatabaseSync or better-sqlite3) |

Tables: `permissionkit_roles` and `permissionkit_assignments` (prefix configurable with `tablePrefix`, validated as a plain identifier). All values are passed as parameters. Driver errors are wrapped as `PK_STORE_QUERY_FAILED` with only the first line of the driver message, so connection strings never leak.

`getAssignments(subjectId, tenantId)` returns global assignments plus that tenant's assignments.

## Memory store

`new MemoryRoleStore({ roles, assignments })`: for tests, prototypes and single-instance services with static roles.

## Keeping engines in sync

When roles change in the database, call `loadRoles(engine, store)` again on every instance (via a pub/sub message or a short polling interval). Assignment changes need no reload, since `withStoredAssignments` reads them per request; the cache key includes the subject's roles, so stale decisions are not reused.
