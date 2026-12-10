# FAQ

**Do I need all five tools?**
No. Each package is independent: installing one never installs another.

**Are the packages on npm?**
Yes, under the `@oj-labs` scope, for example `npm install @oj-labs/permissionkit` or `npx @oj-labs/migrateguard check`. Every release is published from the repository's GitHub Actions workflow through npm Trusted Publishing, with provenance you can verify on each package's npm page.

**Why `npx @oj-labs/queuelens` instead of `npx queuelens`?**
The unscoped names `queuelens` and `project-doctor` on npm belong to unrelated projects. Always use the scope.

**Does anything send my data to a server?**
No. WebhookLab, QueueLens, MigrateGuard and PermissionKit make no outbound requests except the ones you configure (forward/replay targets, alert webhooks, your databases). Project Doctor contacts the public npm registry only with `--online`, sending package names and version ranges.

**Does MigrateGuard replace my migration tool?**
No. It reads the migrations your tool (Prisma, Knex, Flyway, golang-migrate, Laravel, Rails, Drizzle, Supabase…) generates, and it never runs them.

**Why does MigrateGuard flag a migration that ran fine locally?**
Most of its warnings are about production conditions: large tables, concurrent traffic, application instances still running the old code during a deploy. Heuristic findings say so. Connect a read-only database to let it use real table sizes.

**Can PermissionKit run in the browser?**
Yes. It has no Node.js dependencies, which is how the playground works. Authorization must still be enforced on the server; browser checks are for UX only.

**Which queue systems does QueueLens support?**
BullMQ on Redis. The adapter interface is designed for others; contributions are welcome.

**Which Node.js versions are supported?**
Node.js 22.12 and newer (the current LTS lines are 22, 24 and 26). MigrateGuard's SQLite inspection uses the built-in `node:sqlite`, available from Node 22.5.
