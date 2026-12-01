import type { INestApplication } from "@nestjs/common";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/bootstrap.js";

let app: INestApplication;
let base = "";
beforeAll(async () => {
  app = await createApp();
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(() => app.close());

const as = (user: string, method = "GET", body?: unknown) => ({
  method,
  headers: { "x-user": user, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
});

describe("NestJS + PermissionKit", () => {
  it("enforces role permissions from @RequirePermission", async () => {
    expect((await fetch(`${base}/projects`, as("linus"))).status).toBe(200);
    expect(
      (await fetch(`${base}/projects/apollo`, as("linus", "PATCH", { name: "x" }))).status,
    ).toBe(403);
    expect(
      (await fetch(`${base}/projects/apollo`, as("grace", "PATCH", { name: "Apollo 2" }))).status,
    ).toBe(200);
  });

  it("evaluates resource policies", async () => {
    expect((await fetch(`${base}/projects/apollo/archive`, as("grace", "PATCH"))).status).toBe(200);
    expect((await fetch(`${base}/projects/gemini/archive`, as("grace", "PATCH"))).status).toBe(403);
  });

  it("supports wildcard grants for owners", async () => {
    expect((await fetch(`${base}/projects/gemini`, as("ada", "DELETE"))).status).toBe(200);
  });

  it("denies anonymous requests", async () => {
    expect((await fetch(`${base}/projects`)).status).toBe(403);
  });
});
