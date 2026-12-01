import { describe, expect, it, vi } from "vitest";
import {
  ConfigurationError,
  ForbiddenError,
  all,
  createPermissionEngine,
  hasRelation,
  isOwner,
  not,
  type Decision,
} from "../src/index.js";

const roles = {
  admin: { permissions: ["users.*", "posts.*"], inherits: ["editor"] },
  editor: { permissions: ["posts.read", "posts.create", "posts.update"], inherits: ["viewer"] },
  viewer: ["posts.read", "users.read"],
};

describe("role-based access", () => {
  const engine = createPermissionEngine({ roles });

  it("allows permissions granted by a role", async () => {
    const d = await engine.check({
      subject: { id: "u1", roles: ["editor"] },
      action: "posts.update",
    });
    expect(d).toMatchObject({
      allowed: true,
      reason: "role",
      matched: { role: "editor", pattern: "posts.update" },
    });
  });

  it("denies by default", async () => {
    const d = await engine.check({
      subject: { id: "u1", roles: ["viewer"] },
      action: "posts.delete",
    });
    expect(d).toMatchObject({ allowed: false, reason: "no_match" });
  });

  it("follows inheritance transitively", async () => {
    expect(await engine.can({ subject: { id: "u", roles: ["admin"] }, action: "users.read" })).toBe(
      true,
    );
    const d = await engine.check({ subject: { id: "u", roles: ["editor"] }, action: "users.read" });
    expect(d.matched?.role).toBe("viewer");
  });

  it("combines multiple roles", async () => {
    const e = createPermissionEngine({ roles: { a: ["x.read"], b: ["y.read"] } });
    const subject = { id: "u", roles: ["a", "b"] };
    expect(await e.can({ subject, action: "x.read" })).toBe(true);
    expect(await e.can({ subject, action: "y.read" })).toBe(true);
    expect(await e.can({ subject, action: "z.read" })).toBe(false);
  });

  it("ignores unknown role names instead of failing open", async () => {
    expect(
      await engine.can({ subject: { id: "u", roles: ["superuser"] }, action: "posts.read" }),
    ).toBe(false);
  });

  it("supports direct subject permissions", async () => {
    const d = await engine.check({
      subject: { id: "u", permissions: ["reports.export"] },
      action: "reports.export",
    });
    expect(d).toMatchObject({ allowed: true, reason: "direct" });
  });

  it("authorize throws ForbiddenError with status 403", async () => {
    await expect(
      engine.authorize({ subject: { id: "u" }, action: "posts.read" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      engine.authorize({ subject: { id: "u" }, action: "posts.read" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("filters resource lists preserving order", async () => {
    const e = createPermissionEngine({
      policies: [{ name: "own", action: "docs.read", condition: isOwner() }],
    });
    const docs = [
      { id: "1", ownerId: "u" },
      { id: "2", ownerId: "x" },
      { id: "3", ownerId: "u" },
    ];
    const visible = await e.filter({ subject: { id: "u" }, action: "docs.read" }, docs);
    expect(visible.map((d) => d.id)).toEqual(["1", "3"]);
  });
});

describe("explicit deny", () => {
  it("subject deny overrides any role grant", async () => {
    const e = createPermissionEngine({ roles });
    const d = await e.check({
      subject: { id: "u", roles: ["admin"], deny: ["users.delete"] },
      action: "users.delete",
    });
    expect(d).toMatchObject({ allowed: false, reason: "explicit_deny" });
  });

  it("role deny overrides grants from other roles", async () => {
    const e = createPermissionEngine({
      roles: { ...roles, suspended: { deny: ["posts.*"] } },
    });
    const d = await e.check({
      subject: { id: "u", roles: ["admin", "suspended"] },
      action: "posts.create",
    });
    expect(d).toMatchObject({
      allowed: false,
      reason: "explicit_deny",
      matched: { role: "suspended" },
    });
  });

  it("deny policies block even when a role allows", async () => {
    const e = createPermissionEngine({
      roles,
      policies: [
        {
          name: "no-writes-during-freeze",
          action: "posts.*",
          effect: "deny",
          condition: ({ context }) => context.freeze === true,
        },
      ],
    });
    const subject = { id: "u", roles: ["admin"] };
    expect(await e.can({ subject, action: "posts.update", context: { freeze: true } })).toBe(false);
    expect(await e.can({ subject, action: "posts.update", context: { freeze: false } })).toBe(true);
  });
});

describe("policies and conditions", () => {
  it("supports the update-own-post policy", async () => {
    const e = createPermissionEngine({ roles });
    e.definePolicy({
      name: "update-own-post",
      action: "posts.update",
      condition: ({ subject, resource }) => subject.id === resource?.authorId,
    });
    const post = { type: "post", id: "p1", authorId: "u1" };
    expect(await e.can({ subject: { id: "u1" }, action: "posts.update", resource: post })).toBe(
      true,
    );
    expect(await e.can({ subject: { id: "u2" }, action: "posts.update", resource: post })).toBe(
      false,
    );
  });

  it("supports conditional role permissions", async () => {
    const e = createPermissionEngine({
      roles: {
        author: {
          permissions: ["posts.read", { action: "posts.delete", when: isOwner("authorId") }],
        },
      },
    });
    const subject = { id: "u1", roles: ["author"] };
    expect(await e.can({ subject, action: "posts.delete", resource: { authorId: "u1" } })).toBe(
      true,
    );
    expect(await e.can({ subject, action: "posts.delete", resource: { authorId: "u2" } })).toBe(
      false,
    );
  });

  it("only a literal true passes a condition", async () => {
    const e = createPermissionEngine({
      policies: [{ name: "sloppy", action: "a.b", condition: (() => "yes") as never }],
    });
    expect(await e.can({ subject: { id: "u" }, action: "a.b" })).toBe(false);
  });

  it("fails closed and reports when a condition throws", async () => {
    const e = createPermissionEngine({
      policies: [
        {
          name: "broken",
          action: "a.b",
          condition: () => {
            throw new Error("db unavailable");
          },
        },
      ],
    });
    const d = await e.check({ subject: { id: "u" }, action: "a.b" });
    expect(d).toMatchObject({ allowed: false, reason: "condition_error" });
    expect(d.error).toContain("db unavailable");
  });

  it("fails closed when a deny policy throws, even if a role allows", async () => {
    const e = createPermissionEngine({
      roles: { r: ["a.b"] },
      policies: [
        {
          name: "deny-broken",
          action: "a.b",
          effect: "deny",
          condition: () => {
            throw new Error("boom");
          },
        },
      ],
    });
    expect(await e.check({ subject: { id: "u", roles: ["r"] }, action: "a.b" })).toMatchObject({
      allowed: false,
      reason: "condition_error",
    });
  });

  it("composes conditions and supports relationship lookups", async () => {
    const relations = new Set(["u1:editor:doc1"]);
    const e = createPermissionEngine({
      relationResolver: ({ subject, relation, resource }) =>
        relations.has(`${subject.id}:${relation}:${resource?.id}`),
      policies: [
        {
          name: "editors-edit-unlocked",
          action: "docs.update",
          condition: all(
            hasRelation("editor"),
            not(({ resource }) => resource?.locked === true),
          ),
        },
      ],
    });
    expect(
      await e.can({ subject: { id: "u1" }, action: "docs.update", resource: { id: "doc1" } }),
    ).toBe(true);
    expect(
      await e.can({
        subject: { id: "u1" },
        action: "docs.update",
        resource: { id: "doc1", locked: true },
      }),
    ).toBe(false);
    expect(
      await e.can({ subject: { id: "u2" }, action: "docs.update", resource: { id: "doc1" } }),
    ).toBe(false);
  });

  it("rejects duplicate policy names", () => {
    const e = createPermissionEngine();
    e.definePolicy({ name: "p", action: "a.b", condition: () => true });
    expect(() => e.definePolicy({ name: "p", action: "a.b", condition: () => true })).toThrow(
      ConfigurationError,
    );
    expect(e.removePolicy("p")).toBe(true);
    expect(() => e.definePolicy({ name: "p", action: "a.b", condition: () => true })).not.toThrow();
  });
});

describe("resource-scoped roles", () => {
  const e = createPermissionEngine({ roles: { maintainer: ["repo.push", "repo.merge"] } });
  const subject = {
    id: "u",
    roles: [{ role: "maintainer", resourceType: "repo", resourceId: "oj-labs" }],
  };

  it("applies only to the matching resource", async () => {
    expect(
      await e.can({ subject, action: "repo.push", resource: { type: "repo", id: "oj-labs" } }),
    ).toBe(true);
    expect(
      await e.can({ subject, action: "repo.push", resource: { type: "repo", id: "other" } }),
    ).toBe(false);
    expect(await e.can({ subject, action: "repo.push" })).toBe(false);
  });
});

describe("typed actions", () => {
  it("rejects requests and configuration with unknown actions", async () => {
    const e = createPermissionEngine({
      actions: ["posts.read", "posts.update"],
      roles: { r: ["posts.read"] },
    });
    // @ts-expect-error — "post.read" is not a declared action
    const d = await e.check({ subject: { id: "u", roles: ["r"] }, action: "post.read" });
    expect(d).toMatchObject({ allowed: false, reason: "invalid_request" });
    expect(() =>
      createPermissionEngine({ actions: ["posts.read"], roles: { r: ["posts.reed"] } }),
    ).toThrow(/unknown action/);
  });
});

describe("configuration validation", () => {
  it("detects inheritance cycles", () => {
    expect(() =>
      createPermissionEngine({ roles: { a: { inherits: ["b"] }, b: { inherits: ["a"] } } }),
    ).toThrow(/cycle/);
  });

  it("detects unknown parent roles", () => {
    expect(() => createPermissionEngine({ roles: { a: { inherits: ["ghost"] } } })).toThrow(
      /unknown role "ghost"/,
    );
  });

  it("rejects invalid patterns", () => {
    for (const bad of ["post*", "*.delete", "posts..read", "posts.*.read", ""]) {
      expect(() => createPermissionEngine({ roles: { r: [bad] } }), bad).toThrow(
        ConfigurationError,
      );
    }
  });

  it("keeps previous roles when an update is invalid", async () => {
    const e = createPermissionEngine({ roles: { r: ["a.b"] } });
    expect(() => e.setRole("x", { inherits: ["missing"] })).toThrow();
    expect(await e.can({ subject: { id: "u", roles: ["r"] }, action: "a.b" })).toBe(true);
    expect(e.snapshot().roles.map((r) => r.name)).toEqual(["r"]);
  });

  it("refuses to remove a role that others inherit", () => {
    const e = createPermissionEngine({ roles });
    expect(() => e.removeRole("viewer")).toThrow(/unknown role "viewer"/);
  });
});

describe("caching", () => {
  it("serves repeated static decisions from cache", async () => {
    const e = createPermissionEngine({ roles });
    const req = { subject: { id: "u", roles: ["editor"] }, action: "posts.read" };
    expect((await e.check(req)).cached).toBe(false);
    expect((await e.check(req)).cached).toBe(true);
  });

  it("never caches decisions that evaluated conditions", async () => {
    let allow = true;
    const e = createPermissionEngine({
      policies: [{ name: "flag", action: "a.b", condition: () => allow }],
    });
    const req = { subject: { id: "u" }, action: "a.b" };
    expect(await e.can(req)).toBe(true);
    allow = false;
    expect(await e.can(req)).toBe(false);
  });

  it("invalidates when roles or policies change", async () => {
    const e = createPermissionEngine({ roles: { r: ["a.b"] } });
    const req = { subject: { id: "u", roles: ["r"] }, action: "a.b" };
    expect(await e.can(req)).toBe(true);
    e.setRole("r", { deny: ["a.b"] });
    expect(await e.can(req)).toBe(false);
  });

  it("does not share decisions across subjects or role sets", async () => {
    const e = createPermissionEngine({ roles });
    await e.check({ subject: { id: "u", roles: ["admin"] }, action: "users.delete" });
    expect(await e.can({ subject: { id: "u", roles: ["viewer"] }, action: "users.delete" })).toBe(
      false,
    );
    expect(await e.can({ subject: { id: "v", roles: ["viewer"] }, action: "users.delete" })).toBe(
      false,
    );
  });

  it("supports manual per-subject invalidation", async () => {
    const e = createPermissionEngine({ roles });
    await e.check({ subject: { id: "u", roles: ["viewer"] }, action: "posts.read" });
    await e.check({ subject: { id: "v", roles: ["viewer"] }, action: "posts.read" });
    expect(e.invalidate("u")).toBe(1);
  });

  it("can be disabled", async () => {
    const e = createPermissionEngine({ roles, cache: false });
    const req = { subject: { id: "u", roles: ["viewer"] }, action: "posts.read" };
    await e.check(req);
    expect((await e.check(req)).cached).toBe(false);
  });
});

describe("audit hooks and versioning", () => {
  it("emits every decision with the policy version", async () => {
    const seen: Decision[] = [];
    const e = createPermissionEngine({
      roles,
      version: "2026-11-01",
      onDecision: (d) => void seen.push(d),
    });
    await e.can({ subject: { id: "u", roles: ["viewer"] }, action: "posts.read" });
    await e.can({ subject: { id: "u", roles: ["viewer"] }, action: "posts.delete" });
    expect(seen.map((d) => [d.allowed, d.policyVersion])).toEqual([
      [true, "2026-11-01"],
      [false, "2026-11-01"],
    ]);
  });

  it("audit failures never change the decision", async () => {
    const onAuditError = vi.fn();
    const e = createPermissionEngine({
      roles,
      onDecision: () => {
        throw new Error("log sink down");
      },
      onAuditError,
    });
    expect(await e.can({ subject: { id: "u", roles: ["viewer"] }, action: "posts.read" })).toBe(
      true,
    );
    expect(onAuditError).toHaveBeenCalledOnce();
  });

  it("produces a serialisable snapshot", () => {
    const e = createPermissionEngine({
      roles,
      policies: [{ name: "p", action: "a.b", condition: () => true }],
    });
    const snap = e.snapshot();
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
    expect(snap.roles.find((r) => r.name === "admin")?.inherits).toEqual(["editor"]);
  });

  it("is deterministic across repeated evaluations", async () => {
    const e = createPermissionEngine({ roles, cache: false });
    const req = {
      subject: { id: "u", roles: ["viewer", "editor", "admin"] },
      action: "posts.read",
    };
    const first = await e.check(req);
    for (let i = 0; i < 20; i++) {
      expect((await e.check(req)).matched).toEqual(first.matched);
    }
  });
});

describe("permissionsFor", () => {
  it("lists unconditional permissions minus denies", () => {
    const e = createPermissionEngine({ roles });
    expect(e.permissionsFor({ id: "u", roles: ["editor"], deny: ["posts.create"] })).toEqual([
      "posts.read",
      "posts.update",
      "users.read",
    ]);
  });
});
