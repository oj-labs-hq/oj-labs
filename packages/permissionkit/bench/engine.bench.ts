import { test } from "vitest";
import { createPermissionEngine, isOwner } from "../src/index.js";

const roles: Record<string, { permissions: string[]; inherits?: string[] }> = {};
for (let i = 0; i < 50; i++) {
  roles[`role${i}`] = {
    permissions: Array.from({ length: 20 }, (_, j) => `module${i}.action${j}`),
    inherits: i > 0 ? [`role${i - 1}`] : [],
  };
}

const cached = createPermissionEngine({ roles });
const uncached = createPermissionEngine({ roles, cache: false });
const withPolicy = createPermissionEngine({
  roles,
  cache: false,
  policies: [{ name: "own", action: "docs.update", condition: isOwner() }],
});
const subject = { id: "u", roles: ["role49"] };

test("PermissionKit decision latency", async ({ bench }) => {
  await bench.compare(
    bench("cached role decision (deep inheritance)", async () => {
      await cached.can({ subject, action: "module0.action19" });
    }),
    bench("uncached role decision (deep inheritance, 1000 grants)", async () => {
      await uncached.can({ subject, action: "module0.action19" });
    }),
    bench("uncached deny-by-default miss", async () => {
      await uncached.can({ subject, action: "nothing.here" });
    }),
    bench("policy condition evaluation", async () => {
      await withPolicy.can({
        subject: { id: "u" },
        action: "docs.update",
        resource: { ownerId: "u" },
      });
    }),
  );
});
