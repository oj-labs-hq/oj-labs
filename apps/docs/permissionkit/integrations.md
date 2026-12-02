# Framework integrations

The integrations are typed structurally, so PermissionKit does not depend on any framework version. Every integration takes:

| Option          | Description                                                             |
| --------------- | ----------------------------------------------------------------------- |
| `subject(req)`  | Return the authenticated subject, or `undefined` for anonymous requests |
| `resource(req)` | Optional: load the resource being acted on (may be async)               |
| `context(req)`  | Optional: request facts for conditions (IP, MFA, feature flags)         |

Anonymous requests get **401**, denied requests **403**, and both use generic bodies (`PK_UNAUTHENTICATED`, `PK_FORBIDDEN`) that never reveal the policy. Errors thrown by your loaders are passed to the framework's error handling; they never result in access.

## Express

```ts
import { requirePermission } from "@oj-labs/permissionkit/express";

app.patch(
  "/posts/:id",
  requirePermission(permissions, "posts.update", {
    subject: (req) => req.user,
    resource: (req) => db.posts.find(req.params.id),
  }),
  updatePost,
);
```

The decision is available as `res.locals.permissionDecision`. Pass `onDenied(req, res, status, decision)` for custom responses.

## Fastify

```ts
import { requirePermission } from "@oj-labs/permissionkit/fastify";

app.delete(
  "/posts/:id",
  {
    preHandler: requirePermission(permissions, "posts.delete", { subject: (req) => req.user }),
  },
  deletePost,
);
```

## NestJS

```ts
import { RequirePermission, createPermissionGuard } from "@oj-labs/permissionkit/nestjs";

// main.ts
app.useGlobalGuards(createPermissionGuard(permissions, { subject: (req) => req.user }));

// controller
@Controller("posts")
export class PostsController {
  @Patch(":id")
  @RequirePermission("posts.update", { resource: (req) => posts.find(req.params.id) })
  update() { … }
}
```

Routes without `@RequirePermission` are allowed by default so the guard can be global. Use `unannotated: "deny"` for deny-by-default APIs. When the guard denies, Nest responds with **403**, including anonymous requests; throw `UnauthorizedException` from `subject` if you want 401.

## Anything else

Call the engine directly:

```ts
const decision = await permissions.check({
  subject,
  action: "reports.export",
  context: { ip: req.ip },
});
if (!decision.allowed) return reply(403);
```

Runnable examples with tests: [`examples/express`](https://github.com/oj-labs-hq/oj-labs/tree/main/examples/express), [`examples/fastify`](https://github.com/oj-labs-hq/oj-labs/tree/main/examples/fastify), [`examples/nestjs`](https://github.com/oj-labs-hq/oj-labs/tree/main/examples/nestjs).
