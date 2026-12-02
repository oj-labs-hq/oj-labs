<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark-on-dark.svg" />
    <img src="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark.svg" width="56" alt="OJ Labs" />
  </picture>
</p>

# PermissionKit

**A framework-independent, deny-by-default authorization engine for TypeScript.**

Roles with inheritance, direct and resource-scoped grants, conditional permissions, policies, explicit denies, multi-tenant isolation, safe caching, policy versioning and audit hooks. No runtime dependencies; runs in Node.js, edge runtimes and browsers.

```bash
npm install @oj-labs/permissionkit
```

```ts
import { createPermissionEngine, isOwner } from "@oj-labs/permissionkit";

const permissions = createPermissionEngine({
  actions: ["posts.read", "posts.create", "posts.update", "posts.delete"], // optional: typed & typo-proof
  roles: {
    viewer: ["posts.read"],
    author: { permissions: ["posts.create"], inherits: ["viewer"] },
    admin: { permissions: ["posts.*"], inherits: ["author"] },
  },
});

permissions.definePolicy({
  name: "update-own-post",
  action: "posts.update",
  condition: ({ subject, resource }) => subject.id === resource?.authorId,
});

await permissions.can({
  subject: { id: "u1", roles: ["author"] },
  action: "posts.update",
  resource: { authorId: "u1" },
}); // true
const decision = await permissions.check({
  subject: { id: "u1", roles: ["viewer"] },
  action: "posts.delete",
});
// { allowed: false, reason: "no_match", policyVersion: "1", cached: false, ... }
```

## How decisions are made

1. Invalid requests are denied (`invalid_request`).
2. With `multiTenant: true`, a missing tenant or a resource in another tenant is denied.
3. **Explicit denies win**: subject `deny`, role `deny`, and `effect: "deny"` policies.
4. Unconditional grants from roles (with inheritance) and direct subject permissions.
5. Conditional role permissions and allow policies. A condition must return exactly `true`; a throwing condition fails closed (`condition_error`).
6. Otherwise: **deny** (`no_match`).

## Highlights

- **Safe wildcards**: `posts.*` matches `posts.update` but not `postsarchive.read`. The global `*` must be explicitly enabled.
- **Resource-scoped roles**: `{ role: "maintainer", resourceType: "repo", resourceId: "oj-labs" }`.
- **Tenancy**: `{ role: "admin", tenantId: "acme" }` only applies when the subject acts in `acme`.
- **Caching** never stores decisions that evaluated conditions, and keys include the full security context (subject, roles, tenant, resource identity, policy revision).
- **Audit**: `onDecision(decision, request)`; audit failures never change a decision.
- **Persistence**: `MemoryRoleStore` and `SqlRoleStore` (PostgreSQL, MySQL, SQLite via `pg`, `mysql2`, `node:sqlite` or better-sqlite3).
- **ReBAC-ready**: `relationResolver` plus the `hasRelation("editor")` condition.

## Framework integrations

```ts
import { requirePermission } from "@oj-labs/permissionkit/express"; // also /fastify
app.patch(
  "/posts/:id",
  requirePermission(permissions, "posts.update", {
    subject: (req) => req.user,
    resource: (req) => loadPost(req.params.id),
  }),
  handler,
);
```

```ts
import { RequirePermission, createPermissionGuard } from "@oj-labs/permissionkit/nestjs";
app.useGlobalGuards(createPermissionGuard(permissions, { subject: (req) => req.user }));
// @RequirePermission("posts.update") on controller methods
```

Denials return `401` (no subject) or `403` with a generic body that does not reveal the policy.

Full documentation: [`apps/docs/permissionkit`](../../apps/docs/permissionkit/index.md). License: MIT.
