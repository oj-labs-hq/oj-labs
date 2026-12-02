import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  MemoryRoleStore,
  SqlRoleStore,
  createPermissionEngine,
  loadRoles,
  pgExecutor,
  sqliteExecutor,
  withStoredAssignments,
  type RoleStore,
} from "../src/index.js";

const require = createRequire(import.meta.url);
// node:sqlite ships with Node 22.5+; SQLite-backed tests are skipped on older versions.
const sqlite = (() => {
  try {
    return require("node:sqlite") as typeof import("node:sqlite");
  } catch {
    return undefined;
  }
})();

/** Contract tests every RoleStore implementation must pass. */
function contract(name: string, makeStore: () => Promise<RoleStore>, skip = false) {
  describe.skipIf(skip)(`${name} RoleStore contract`, () => {
    it("saves, lists, updates and deletes roles", async () => {
      const store = await makeStore();
      await store.saveRole({ name: "viewer", permissions: ["posts.read"], deny: [], inherits: [] });
      await store.saveRole({
        name: "editor",
        permissions: ["posts.update"],
        deny: ["posts.delete"],
        inherits: ["viewer"],
        description: "Edits",
      });
      await store.saveRole({
        name: "viewer",
        permissions: ["posts.read", "users.read"],
        deny: [],
        inherits: [],
      });
      const roles = await store.listRoles();
      expect(roles.map((r) => r.name)).toEqual(["editor", "viewer"]);
      expect(roles[1]!.permissions).toEqual(["posts.read", "users.read"]);
      expect(roles[0]!.description).toBe("Edits");
      await store.deleteRole("editor");
      expect((await store.listRoles()).map((r) => r.name)).toEqual(["viewer"]);
    });

    it("stores scoped assignments idempotently and filters by tenant", async () => {
      const store = await makeStore();
      await store.assign("u1", { role: "viewer" });
      await store.assign("u1", { role: "admin", tenantId: "acme" });
      await store.assign("u1", { role: "admin", tenantId: "acme" });
      await store.assign("u1", { role: "admin", tenantId: "globex" });
      await store.assign("u1", { role: "maintainer", resourceType: "repo", resourceId: "r1" });
      expect(await store.getAssignments("u1")).toHaveLength(4);
      const acme = await store.getAssignments("u1", "acme");
      expect(acme).toContainEqual({ role: "admin", tenantId: "acme" });
      expect(acme).not.toContainEqual({ role: "admin", tenantId: "globex" });
      expect(acme).toContainEqual({ role: "viewer" });
      await store.unassign("u1", { role: "admin", tenantId: "acme" });
      expect(await store.getAssignments("u1", "acme")).not.toContainEqual({
        role: "admin",
        tenantId: "acme",
      });
    });

    it("drives the engine end to end", async () => {
      const store = await makeStore();
      await store.saveRole({ name: "viewer", permissions: ["posts.read"], deny: [], inherits: [] });
      await store.saveRole({
        name: "editor",
        permissions: ["posts.update"],
        deny: [],
        inherits: ["viewer"],
      });
      await store.assign("u1", { role: "editor", tenantId: "acme" });
      const engine = createPermissionEngine({ multiTenant: true });
      expect(await loadRoles(engine, store)).toBe(2);
      const inAcme = await withStoredAssignments(store, { id: "u1", tenantId: "acme" });
      const inGlobex = await withStoredAssignments(store, { id: "u1", tenantId: "globex" });
      expect(await engine.can({ subject: inAcme, action: "posts.read" })).toBe(true);
      expect(await engine.can({ subject: inGlobex, action: "posts.read" })).toBe(false);
    });

    it("rejects invalid roles atomically on load", async () => {
      const store = await makeStore();
      await store.saveRole({ name: "ok", permissions: ["a.b"], deny: [], inherits: [] });
      await store.saveRole({ name: "bad", permissions: [], deny: [], inherits: ["missing"] });
      const engine = createPermissionEngine({ roles: { existing: ["x.y"] } });
      await expect(loadRoles(engine, store)).rejects.toThrow(/unknown role/);
      expect(engine.snapshot().roles.map((r) => r.name)).toEqual(["existing"]);
    });
  });
}

contract("Memory", async () => new MemoryRoleStore());

contract(
  "SQLite (node:sqlite)",
  async () => {
    const store = new SqlRoleStore({
      dialect: "sqlite",
      executor: sqliteExecutor(new sqlite!.DatabaseSync(":memory:")),
    });
    await store.migrate();
    return store;
  },
  !sqlite,
);

contract("PostgreSQL (PGlite)", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const store = new SqlRoleStore({ dialect: "postgres", executor: pgExecutor(new PGlite()) });
  await store.migrate();
  return store;
});

describe("SqlRoleStore safety", () => {
  it("refuses unsafe table prefixes", () => {
    expect(
      () =>
        new SqlRoleStore({
          dialect: "postgres",
          executor: { query: async () => [] },
          tablePrefix: "x; drop table y;--",
        }),
    ).toThrow();
  });

  it("does not leak driver error details such as connection strings", async () => {
    const store = new SqlRoleStore({
      dialect: "postgres",
      executor: {
        query: async () => {
          throw new Error("connect ECONNREFUSED\npostgres://admin:secret@db:5432/app");
        },
      },
    });
    const err = await store.listRoles().catch((e: Error) => e);
    expect(String(err)).not.toContain("secret");
    expect((err as unknown as { code: string }).code).toBe("PK_STORE_QUERY_FAILED");
  });

  it.skipIf(!sqlite)("uses parameters, so hostile values are stored literally", async () => {
    const store = new SqlRoleStore({
      dialect: "sqlite",
      executor: sqliteExecutor(new sqlite!.DatabaseSync(":memory:")),
    });
    await store.migrate();
    const evil = "u1'); DELETE FROM permissionkit_roles; --";
    await store.saveRole({ name: "viewer", permissions: [], deny: [], inherits: [] });
    await store.assign(evil, { role: "viewer" });
    expect(await store.getAssignments(evil)).toEqual([{ role: "viewer" }]);
    expect(await store.listRoles()).toHaveLength(1);
  });
});
