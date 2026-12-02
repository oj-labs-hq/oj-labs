# Getting started

OJ Labs is five independent tools. Install only the one you need: none of them depends on another.

| You want to…                                                   | Use            | Start with                           |
| -------------------------------------------------------------- | -------------- | ------------------------------------ |
| Stop risky SQL migrations in code review or CI                 | MigrateGuard   | `npx @oj-labs/migrateguard init`     |
| Debug webhooks from Stripe, GitHub, Paystack, Shopify… locally | WebhookLab     | `npx @oj-labs/webhooklab listen`     |
| Add authorization to a Node.js backend                         | PermissionKit  | `npm install @oj-labs/permissionkit` |
| See what your BullMQ queues and workers are doing              | QueueLens      | `npx @oj-labs/queuelens start`       |
| Check a project's health before shipping                       | Project Doctor | `npx @oj-labs/project-doctor check`  |

::: warning Use the scoped package names
The unscoped npm names `queuelens` and `project-doctor` belong to unrelated packages by other authors. Always use the `@oj-labs/` scope: `npx @oj-labs/queuelens`, not `npx queuelens`.
:::

::: info Publication status
The packages are prepared for npm but have not been published yet. Until they are, build from source: see [Installation](/installation#from-source).
:::

## Five-minute tour

```bash
# 1. Check your migrations
npx @oj-labs/migrateguard init
npx @oj-labs/migrateguard check

# 2. Catch webhooks and forward them to your app
npx @oj-labs/webhooklab listen --forward http://localhost:3000/api/webhooks

# 3. Explore QueueLens without Redis
npx @oj-labs/queuelens start --demo

# 4. Diagnose the project
npx @oj-labs/project-doctor check
```

```ts
// 5. Authorize a request
import { createPermissionEngine } from "@oj-labs/permissionkit";

const permissions = createPermissionEngine({
  roles: { editor: ["posts.read", "posts.update"], viewer: ["posts.read"] },
});
await permissions.can({ subject: { id: "u1", roles: ["viewer"] }, action: "posts.update" }); // false
```

Every CLI supports `--help`, uses exit code `0` for success, `1` for findings at or above your threshold, `2` for usage or configuration errors and `3` for unexpected failures, and has a machine-readable output format.

You can also try PermissionKit and MigrateGuard in the [playground](https://github.com/oj-labs-hq/oj-labs/tree/main/apps/playground), which runs both engines entirely in the browser.
