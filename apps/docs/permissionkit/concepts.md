# PermissionKit concepts

## Actions and patterns

An **action** is a dotted name: `posts.update`, `billing.invoices.export`. Segments use letters, digits, `_` and `-`.

A **pattern** is what roles and policies grant:

| Pattern        | Matches                                            | Does not match               |
| -------------- | -------------------------------------------------- | ---------------------------- |
| `posts.update` | `posts.update`                                     | anything else                |
| `posts.*`      | `posts.update`, `posts.comments.delete`            | `posts`, `postsarchive.read` |
| `*`            | everything (only with `allowGlobalWildcard: true`) |                              |

Partial-segment globs (`post*`) and mid-pattern wildcards (`*.delete`) are rejected at configuration time because they match far more than intended. Requests must use concrete actions; a request for `posts.*` is invalid and denied.

Pass `actions: [...]` to the engine to declare the full set. Unknown actions in requests are then denied as `invalid_request`, roles and policies that mention unknown actions fail at startup, and TypeScript restricts `action` to the declared union.

## Subjects and resources

```ts
interface Subject {
  id: string;
  roles?: Array<
    string | { role: string; tenantId?: string; resourceType?: string; resourceId?: string }
  >;
  permissions?: string[]; // direct grants
  deny?: string[]; // explicit denies
  tenantId?: string; // the tenant the subject is acting in
  attributes?: Record<string, unknown>;
}

interface Resource {
  type?: string;
  id?: string;
  tenantId?: string;
  [key: string]: unknown;
}
```

A role assignment can be scoped:

- `{ role: "admin", tenantId: "acme" }` applies only while the subject acts in `acme`.
- `{ role: "maintainer", resourceType: "repo", resourceId: "oj-labs" }` applies only to that resource.

Unknown role names grant nothing.

## Roles

```ts
roles: {
  viewer: ["posts.read"],                                     // shorthand
  author: { permissions: ["posts.create"], inherits: ["viewer"] },
  moderator: {
    permissions: ["comments.delete", { action: "posts.update", when: hasAttribute("verified", true) }],
    deny: ["billing.*"],
    inherits: ["author"],
  },
}
```

Inheritance is transitive. Cycles and unknown parents are rejected when the engine is created or when roles are replaced, and invalid updates leave the previous roles in place.

## Policies

```ts
{ name: "freeze", action: "posts.*", effect: "deny", condition: ({ context }) => context.maintenance === true }
{ name: "own-posts", action: ["posts.update", "posts.delete"], condition: isOwner("authorId") }
```

`effect` defaults to `allow`. Conditions receive `{ subject, action, resource, context, relation }` and must return exactly `true` (a truthy object or string does not count). They may be async.

Built-in conditions: `isOwner(field)`, `sameTenant()`, `hasAttribute(name, value)`, `contextEquals(key, value)`, `hasRelation(name)`, composed with `all()`, `any()`, `not()`.

## Evaluation order

1. **Validation**: malformed requests are denied (`invalid_request`).
2. **Tenancy** (`multiTenant: true`): no subject tenant → `missing_tenant`; a resource without `tenantId` → `missing_tenant`; a different tenant → `tenant_mismatch`.
3. **Explicit denies**: subject `deny`, role `deny`, then deny policies. A deny policy whose condition throws denies (`condition_error`).
4. **Unconditional grants**: role permissions (assignment order, then inheritance order), then direct permissions.
5. **Conditional grants**: role conditional permissions, then allow policies. A throwing condition is skipped, and if nothing else allows, the decision is `condition_error`.
6. **Default deny** (`no_match`).

Results are deterministic: the same input always produces the same decision and the same `matched` details.

## Caching

Decisions are cached (default: 10,000 entries, 60-second TTL) only when **no condition was evaluated**. The cache key includes the subject id, tenant, every role assignment, direct permissions and denies, the action, the resource's type/id/tenant, and the engine revision. Any `setRole`, `removeRole`, `replaceRoles`, `definePolicy` or `removePolicy` clears the cache. After changing a user's roles in your database, call `engine.invalidate(userId)`, or rely on the cache key changing when the subject's roles change. Disable it with `cache: false`.

## Versioning and audit

`version` (any string) is stamped on every decision; `revision` increments on every change. `snapshot()` returns a serializable view of roles and policies for review or export. `onDecision(decision, request)` receives every decision; errors thrown by it go to `onAuditError` and never change the result.

## Relationship-based checks

Provide `relationResolver: ({ subject, relation, resource }) => boolean | Promise<boolean>` and use `hasRelation("editor")` in policies. This keeps the engine usable for ReBAC-style models (document sharing, team membership) without changing the core.
