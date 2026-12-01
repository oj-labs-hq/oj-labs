import { describe, expect, it } from "vitest";
import { ConfigurationError, createPermissionEngine } from "../src/index.js";

/**
 * Security regression suite. Each test encodes an attack or misconfiguration that must never
 * result in access being granted.
 */
describe("wildcards", () => {
  it("rejects the global wildcard unless explicitly enabled", () => {
    expect(() => createPermissionEngine({ roles: { root: ["*"] } })).toThrow(ConfigurationError);
    expect(() =>
      createPermissionEngine({ policies: [{ name: "p", action: "*", condition: () => true }] }),
    ).toThrow(ConfigurationError);
  });

  it("allows a global wildcard super-admin only when opted in", async () => {
    const e = createPermissionEngine({ roles: { root: ["*"] }, allowGlobalWildcard: true });
    expect(await e.can({ subject: { id: "u", roles: ["root"] }, action: "anything.at.all" })).toBe(
      true,
    );
  });

  it("scoped wildcards do not leak into sibling prefixes", async () => {
    const e = createPermissionEngine({ roles: { r: ["posts.*"] } });
    const subject = { id: "u", roles: ["r"] };
    expect(await e.can({ subject, action: "posts.update" })).toBe(true);
    expect(await e.can({ subject, action: "posts.comments.delete" })).toBe(true);
    expect(await e.can({ subject, action: "postsarchive.read" })).toBe(false);
    expect(await e.can({ subject, action: "posts" })).toBe(false);
  });

  it("requests containing wildcards are invalid, not matched", async () => {
    const e = createPermissionEngine({ roles: { r: ["posts.read"] } });
    for (const action of ["posts.*", "*", "posts.read ", "posts/read", "../posts.read"]) {
      const d = await e.check({ subject: { id: "u", roles: ["r"] }, action });
      expect(d.allowed, action).toBe(false);
      expect(d.reason).toBe("invalid_request");
    }
  });

  it("direct permissions cannot smuggle in a global wildcard", async () => {
    const e = createPermissionEngine();
    expect(await e.can({ subject: { id: "u", permissions: ["*"] }, action: "users.delete" })).toBe(
      false,
    );
  });
});

describe("privilege escalation", () => {
  it("a role cannot gain permissions by naming itself as a parent", () => {
    expect(() =>
      createPermissionEngine({ roles: { r: { permissions: ["a.b"], inherits: ["r"] } } }),
    ).toThrow(/cycle/);
  });

  it("prototype-polluting role names do not grant access", async () => {
    const e = createPermissionEngine({ roles: { viewer: ["posts.read"] } });
    for (const role of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(await e.can({ subject: { id: "u", roles: [role] }, action: "posts.read" })).toBe(
        false,
      );
    }
  });

  it("malformed subjects are denied, never treated as anonymous-allowed", async () => {
    const e = createPermissionEngine({ roles: { viewer: ["posts.read"] } });
    const bad: unknown[] = [
      null,
      {},
      { id: "" },
      { id: 42, roles: ["viewer"] },
      { id: "u", roles: "viewer" },
      { id: "u", deny: "posts.read" },
    ];
    for (const subject of bad) {
      const d = await e.check({ subject: subject as never, action: "posts.read" });
      expect(d.allowed, JSON.stringify(subject)).toBe(false);
      expect(d.reason).toBe("invalid_request");
    }
  });

  it("invalid deny entries fail closed", async () => {
    const e = createPermissionEngine({ roles: { viewer: ["posts.read"] } });
    const d = await e.check({
      subject: { id: "u", roles: ["viewer"], deny: ["bad pattern!"] },
      action: "posts.read",
    });
    expect(d.allowed).toBe(false);
  });

  it("conditions cannot be satisfied by truthy non-boolean values", async () => {
    const e = createPermissionEngine({
      policies: [
        { name: "owner", action: "a.b", condition: ({ resource }) => resource?.ownerId as never },
      ],
    });
    expect(
      await e.can({ subject: { id: "u" }, action: "a.b", resource: { ownerId: "someone" } }),
    ).toBe(false);
  });
});

describe("tenant isolation", () => {
  const e = createPermissionEngine({
    multiTenant: true,
    roles: { admin: ["invoices.*"], member: ["invoices.read"] },
  });

  it("requires a tenant on every request", async () => {
    const d = await e.check({ subject: { id: "u", roles: ["admin"] }, action: "invoices.read" });
    expect(d).toMatchObject({ allowed: false, reason: "missing_tenant" });
  });

  it("blocks cross-tenant resource access even for admins", async () => {
    const d = await e.check({
      subject: { id: "u", roles: ["admin"], tenantId: "acme" },
      action: "invoices.read",
      resource: { type: "invoice", id: "1", tenantId: "globex" },
    });
    expect(d).toMatchObject({ allowed: false, reason: "tenant_mismatch" });
  });

  it("requires resources to declare a tenant", async () => {
    const d = await e.check({
      subject: { id: "u", roles: ["admin"], tenantId: "acme" },
      action: "invoices.read",
      resource: { type: "invoice", id: "1" },
    });
    expect(d.allowed).toBe(false);
  });

  it("tenant-scoped role assignments only apply in their tenant", async () => {
    const subject = { id: "u", roles: [{ role: "admin", tenantId: "acme" }] };
    expect(
      await e.can({
        subject: { ...subject, tenantId: "acme" },
        action: "invoices.delete",
        resource: { tenantId: "acme" },
      }),
    ).toBe(true);
    expect(
      await e.can({
        subject: { ...subject, tenantId: "globex" },
        action: "invoices.delete",
        resource: { tenantId: "globex" },
      }),
    ).toBe(false);
  });

  it("does not reuse cached decisions across tenants", async () => {
    const subject = { id: "u", roles: [{ role: "admin", tenantId: "acme" }] };
    expect(
      await e.can({ subject: { ...subject, tenantId: "acme" }, action: "invoices.read" }),
    ).toBe(true);
    expect(
      await e.can({ subject: { ...subject, tenantId: "globex" }, action: "invoices.read" }),
    ).toBe(false);
  });

  it("permissionsFor returns nothing without a tenant", () => {
    expect(e.permissionsFor({ id: "u", roles: ["admin"] })).toEqual([]);
  });
});

describe("cache poisoning", () => {
  it("a decision for one resource is not reused for a different resource", async () => {
    const e = createPermissionEngine({ roles: { m: ["repo.push"] } });
    const subject = { id: "u", roles: [{ role: "m", resourceType: "repo", resourceId: "a" }] };
    expect(await e.can({ subject, action: "repo.push", resource: { type: "repo", id: "a" } })).toBe(
      true,
    );
    expect(await e.can({ subject, action: "repo.push", resource: { type: "repo", id: "b" } })).toBe(
      false,
    );
  });

  it("revoking a role takes effect immediately after invalidate", async () => {
    const e = createPermissionEngine({ roles: { r: ["a.b"] } });
    expect(await e.can({ subject: { id: "u", roles: ["r"] }, action: "a.b" })).toBe(true);
    // The application removes the role from the user record; the cache key changes too.
    expect(await e.can({ subject: { id: "u", roles: [] }, action: "a.b" })).toBe(false);
  });

  it("expires entries after the TTL", async () => {
    const e = createPermissionEngine({ roles: { r: ["a.b"] }, cache: { ttlMs: 1 } });
    const req = { subject: { id: "u", roles: ["r"] }, action: "a.b" };
    await e.check(req);
    await new Promise((r) => setTimeout(r, 5));
    expect((await e.check(req)).cached).toBe(false);
  });
});
