import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const headers = (user: string, tenant: string) => ({ "x-user": user, "x-tenant": tenant });

describe("Fastify + PermissionKit (multi-tenant)", async () => {
  const app = await buildApp();

  it("allows access within the tenant", async () => {
    expect(
      (await app.inject({ url: "/invoices/inv_1", headers: headers("alice", "acme") })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/invoices/inv_1",
          headers: headers("alice", "acme"),
        })
      ).statusCode,
    ).toBe(200);
  });

  it("applies tenant-scoped roles: bob is an accountant only in globex", async () => {
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/invoices/inv_1",
          headers: headers("bob", "acme"),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/invoices/inv_2",
          headers: headers("bob", "globex"),
        })
      ).statusCode,
    ).toBe(200);
  });

  it("blocks cross-tenant access even with a valid role", async () => {
    expect(
      (await app.inject({ url: "/invoices/inv_2", headers: headers("alice", "acme") })).statusCode,
    ).toBe(403);
  });

  it("evaluates ownership policies", async () => {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/invoices/inv_1/void",
          headers: headers("alice", "acme"),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/invoices/inv_1/void",
          headers: headers("bob", "acme"),
        })
      ).statusCode,
    ).toBe(403);
  });

  it("returns 401 without credentials", async () => {
    expect((await app.inject({ url: "/invoices/inv_1" })).statusCode).toBe(401);
  });
});
