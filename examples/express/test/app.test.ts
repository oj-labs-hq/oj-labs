import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sign } from "@oj-labs/webhooklab/signatures";
import { createApp, receivedEvents } from "../src/app.js";

let server: Server;
let base = "";
beforeAll(async () => {
  server = createApp("whsec_example").listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const as = (user: string, init: RequestInit = {}) => ({
  ...init,
  headers: { "x-user": user, "content-type": "application/json", ...(init.headers ?? {}) },
});

describe("Express + PermissionKit", () => {
  it("lets readers read but not write", async () => {
    expect((await fetch(`${base}/posts`, as("eve"))).status).toBe(200);
    expect((await fetch(`${base}/posts`, as("eve", { method: "POST", body: "{}" }))).status).toBe(
      403,
    );
    expect((await fetch(`${base}/posts`)).status).toBe(401);
  });

  it("lets authors edit only their own posts; admins edit any", async () => {
    expect(
      (await fetch(`${base}/posts/p1`, as("bob", { method: "PATCH", body: '{"title":"x"}' })))
        .status,
    ).toBe(200);
    expect(
      (await fetch(`${base}/posts/p2`, as("bob", { method: "PATCH", body: '{"title":"x"}' })))
        .status,
    ).toBe(403);
    expect((await fetch(`${base}/posts/p1`, as("ada", { method: "DELETE" }))).status).toBe(204);
  });
});

describe("Stripe webhook verification", () => {
  it("accepts correctly signed events and rejects tampered ones", async () => {
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const good = await fetch(`${base}/webhooks/stripe`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        ...sign("stripe", { body, secret: "whsec_example" }),
      },
    });
    expect(good.status).toBe(200);
    expect(receivedEvents.at(-1)?.type).toBe("checkout.session.completed");
    const bad = await fetch(`${base}/webhooks/stripe`, {
      method: "POST",
      body: body.replace("completed", "expired"),
      headers: {
        "content-type": "application/json",
        ...sign("stripe", { body, secret: "whsec_example" }),
      },
    });
    expect(bad.status).toBe(400);
  });
});
