import "reflect-metadata";
import type { AddressInfo } from "node:net";
import { Controller, Get, Module, Param, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import express from "express";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPermissionEngine, isOwner, type Subject } from "../src/index.js";
import { requirePermission as expressGuard } from "../src/integrations/express.js";
import { requirePermission as fastifyGuard } from "../src/integrations/fastify.js";
import { RequirePermission, createPermissionGuard } from "../src/integrations/nestjs.js";

const engine = createPermissionEngine({
  roles: {
    viewer: ["posts.read"],
    editor: { permissions: ["posts.update"], inherits: ["viewer"] },
  },
  policies: [{ name: "delete-own", action: "posts.delete", condition: isOwner("authorId") }],
});

const users: Record<string, Subject> = {
  alice: { id: "alice", roles: ["editor"] },
  bob: { id: "bob", roles: ["viewer"] },
};
const posts: Record<string, { id: string; authorId: string }> = {
  p1: { id: "p1", authorId: "bob" },
};

const userFromHeader = (h: unknown) => (typeof h === "string" ? users[h] : undefined);

describe("Express", () => {
  let base = "";
  let server: ReturnType<ReturnType<typeof express>["listen"]>;

  beforeAll(async () => {
    const app = express();
    const subject = (req: express.Request) => userFromHeader(req.headers["x-user"]);
    app.get("/posts", expressGuard(engine, "posts.read", { subject }), (_req, res) => {
      res.json({ ok: true });
    });
    app.patch("/posts/:id", expressGuard(engine, "posts.update", { subject }), (_req, res) => {
      res.json({ ok: true });
    });
    app.delete(
      "/posts/:id",
      expressGuard(engine, "posts.delete", {
        subject,
        resource: (req: express.Request) => posts[String(req.params.id)],
      }),
      (_req, res) => {
        res.json({ deleted: true });
      },
    );
    app.get(
      "/boom",
      expressGuard(engine, "posts.read", {
        subject: () => {
          throw new Error("session store down");
        },
      }),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    app.use(
      (
        _err: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(500).json({ error: "internal" });
      },
    );
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("returns 401 for anonymous requests", async () => {
    const res = await fetch(`${base}/posts`);
    expect(res.status).toBe(401);
  });

  it("allows and denies by role", async () => {
    expect((await fetch(`${base}/posts`, { headers: { "x-user": "bob" } })).status).toBe(200);
    expect(
      (await fetch(`${base}/posts/p1`, { method: "PATCH", headers: { "x-user": "bob" } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${base}/posts/p1`, { method: "PATCH", headers: { "x-user": "alice" } })).status,
    ).toBe(200);
  });

  it("evaluates ownership policies using the loaded resource", async () => {
    expect(
      (await fetch(`${base}/posts/p1`, { method: "DELETE", headers: { "x-user": "bob" } })).status,
    ).toBe(200);
    expect(
      (await fetch(`${base}/posts/p1`, { method: "DELETE", headers: { "x-user": "alice" } }))
        .status,
    ).toBe(403);
  });

  it("does not reveal the denial reason", async () => {
    const res = await fetch(`${base}/posts/p1`, { method: "PATCH", headers: { "x-user": "bob" } });
    const body = await res.text();
    expect(body).not.toContain("no_match");
  });

  it("forwards loader errors to the error handler instead of allowing", async () => {
    expect((await fetch(`${base}/boom`)).status).toBe(500);
  });
});

describe("Fastify", () => {
  const app = Fastify();
  const subject = (req: { headers: Record<string, unknown> }) =>
    userFromHeader(req.headers["x-user"]);

  beforeAll(async () => {
    app.get(
      "/posts",
      { preHandler: fastifyGuard(engine, "posts.read", { subject }) },
      async () => ({ ok: true }),
    );
    app.patch(
      "/posts/:id",
      { preHandler: fastifyGuard(engine, "posts.update", { subject }) },
      async () => ({ ok: true }),
    );
    await app.ready();
  });

  afterAll(() => app.close());

  it("enforces permissions in a preHandler", async () => {
    expect((await app.inject({ url: "/posts" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/posts", headers: { "x-user": "bob" } })).statusCode).toBe(
      200,
    );
    expect(
      (await app.inject({ method: "PATCH", url: "/posts/p1", headers: { "x-user": "bob" } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "PATCH", url: "/posts/p1", headers: { "x-user": "alice" } }))
        .statusCode,
    ).toBe(200);
  });
});

describe("NestJS", () => {
  let app: INestApplication;
  let base = "";

  @Controller("posts")
  class PostsController {
    @Get()
    @RequirePermission("posts.read")
    list() {
      return { ok: true };
    }

    @Get("public/info")
    info() {
      return { public: true };
    }

    @Get(":id/delete-check")
    @RequirePermission<{ params: { id: string } }>("posts.delete", {
      resource: (req) => posts[req.params.id],
    })
    deleteCheck(@Param("id") id: string) {
      return { id };
    }
  }

  @Module({ controllers: [PostsController] })
  class AppModule {}

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalGuards(
      createPermissionGuard<{ headers: Record<string, unknown> }>(engine, {
        subject: (req) => userFromHeader(req.headers["x-user"]),
      }),
    );
    await app.listen(0);
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(() => app.close());

  it("enforces @RequirePermission and leaves unannotated routes open", async () => {
    expect((await fetch(`${base}/posts`)).status).toBe(403);
    expect((await fetch(`${base}/posts`, { headers: { "x-user": "bob" } })).status).toBe(200);
    expect((await fetch(`${base}/posts/public/info`)).status).toBe(200);
  });

  it("passes the resolved resource to policies", async () => {
    expect(
      (await fetch(`${base}/posts/p1/delete-check`, { headers: { "x-user": "bob" } })).status,
    ).toBe(200);
    expect(
      (await fetch(`${base}/posts/p1/delete-check`, { headers: { "x-user": "alice" } })).status,
    ).toBe(403);
  });
});
