import express, { type Request } from "express";
import { createPermissionEngine, isOwner, type Subject } from "@oj-labs/permissionkit";
import { requirePermission } from "@oj-labs/permissionkit/express";
import { verify } from "@oj-labs/webhooklab/signatures";

/**
 * A small blog API:
 *  - PermissionKit guards every route (roles + an ownership policy)
 *  - /webhooks/stripe verifies Stripe signatures on the raw body
 *
 * Authentication is out of scope; the demo reads the user from an `x-user` header.
 */
const users: Record<string, Subject> = {
  ada: { id: "ada", roles: ["admin"] },
  bob: { id: "bob", roles: ["author"] },
  eve: { id: "eve", roles: ["reader"] },
};

const posts = new Map([
  ["p1", { id: "p1", title: "Hello", authorId: "bob" }],
  ["p2", { id: "p2", title: "Second post", authorId: "ada" }],
]);

export const permissions = createPermissionEngine({
  actions: ["posts.read", "posts.create", "posts.update", "posts.delete"],
  roles: {
    reader: ["posts.read"],
    author: { permissions: ["posts.create"], inherits: ["reader"] },
    admin: { permissions: ["posts.*"], inherits: ["author"] },
  },
  policies: [
    {
      name: "authors-edit-own-posts",
      action: ["posts.update", "posts.delete"],
      condition: isOwner("authorId"),
    },
  ],
});

export const receivedEvents: Array<{ type: string }> = [];

export function createApp(webhookSecret: string) {
  const app = express();
  const subject = (req: Request) => users[String(req.headers["x-user"] ?? "")];
  const post = (req: Request) => posts.get(String(req.params.id));

  // Signature verification needs the exact bytes, so this route uses express.raw, not express.json.
  app.post("/webhooks/stripe", express.raw({ type: "*/*" }), (req, res) => {
    const result = verify("stripe", {
      headers: req.headers as Record<string, string>,
      body: req.body as Buffer,
      secret: webhookSecret,
    });
    if (!result.valid)
      return void res.status(400).json({ error: `invalid signature: ${result.reason}` });
    const event = JSON.parse((req.body as Buffer).toString("utf8")) as { type: string };
    receivedEvents.push(event);
    res.json({ received: true });
  });

  app.use(express.json());
  app.get("/posts", requirePermission(permissions, "posts.read", { subject }), (_req, res) => {
    res.json([...posts.values()]);
  });
  app.post("/posts", requirePermission(permissions, "posts.create", { subject }), (req, res) => {
    const id = `p${posts.size + 1}`;
    const created = {
      id,
      title: String(req.body?.title ?? "Untitled"),
      authorId: subject(req)!.id,
    };
    posts.set(id, created);
    res.status(201).json(created);
  });
  app.patch(
    "/posts/:id",
    requirePermission(permissions, "posts.update", { subject, resource: post }),
    (req, res) => {
      const p = post(req)!;
      p.title = String(req.body?.title ?? p.title);
      res.json(p);
    },
  );
  app.delete(
    "/posts/:id",
    requirePermission(permissions, "posts.delete", { subject, resource: post }),
    (req, res) => {
      posts.delete(String(req.params.id));
      res.status(204).end();
    },
  );
  return app;
}
