# PermissionKit

PermissionKit is a deny-by-default authorization engine for TypeScript backends. It starts with role-based access control and adds what real applications need: direct and resource-scoped grants, conditional permissions, policies, explicit denies, multi-tenant isolation, safe caching, versioning and audit hooks. It has no runtime dependencies and runs in Node.js, edge runtimes and browsers.

<img class="product-shot" src="/screenshots/permissionkit-playground.png" alt="PermissionKit playground evaluating a request against roles and policies" />

## Install

```bash
npm install @oj-labs/permissionkit
```

## Quick start

```ts
import { createPermissionEngine } from "@oj-labs/permissionkit";

const permissions = createPermissionEngine({
  roles: {
    admin: ["users.read", "users.write"],
    editor: ["users.read"],
    viewer: ["users.read"],
  },
});

const allowed = await permissions.can({
  subject: { id: "user_123", roles: ["editor"] },
  action: "users.read",
});
// true
```

Add ownership with a policy:

```ts
permissions.definePolicy({
  name: "update-own-post",
  action: "posts.update",
  condition: ({ subject, resource }) => subject.id === resource?.authorId,
});

await permissions.can({ subject: user, action: "posts.update", resource: post });
```

Get the full decision when you need to log or debug it:

```ts
const decision = await permissions.check({ subject: user, action: "posts.delete", resource: post });
// { allowed: false, reason: "no_match", action: "posts.delete", subjectId: "user_123",
//   policyVersion: "1", cached: false, evaluatedAt: "…", durationMs: 0.04 }
```

Throw on denial with `authorize()`: it raises `ForbiddenError` (`status: 403`).

## Next steps

- [Concepts](./concepts): actions, patterns, roles, policies, evaluation order
- [API reference](./api)
- [Framework integrations](./integrations): Express, Fastify, NestJS
- [Persistence](./persistence): store roles and assignments in PostgreSQL, MySQL or SQLite
- [Security model](./security)
