import { createServer, type Server } from "node:http";
import { request as rawRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { parseConfig, type ConfigInput } from "../src/core/config.js";
import { FileRequestStore, MemoryRequestStore } from "../src/core/store.js";
import { startWebhookLab, type WebhookLab } from "../src/server/index.js";
import { sign } from "../src/signatures.js";

const labs: WebhookLab[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(labs.splice(0).map((l) => l.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function lab(
  input: ConfigInput = {},
  extra: Partial<Parameters<typeof startWebhookLab>[0]> = {},
) {
  const config = parseConfig({
    port: 0,
    dashboard: { port: 0 },
    storage: { persist: false },
    ...input,
  });
  const l = await startWebhookLab({
    config,
    store: new MemoryRequestStore(config.retention),
    ...extra,
  });
  labs.push(l);
  return l;
}

/** A real upstream app that records what it receives. */
async function upstream(status = 200) {
  const received: Array<{
    method: string;
    url: string;
    headers: Record<string, unknown>;
    body: Buffer;
  }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      res.writeHead(status, { "content-type": "application/json", "x-upstream": "yes" });
      res.end(JSON.stringify({ ok: status < 400 }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const post = (
  url: string,
  body: string | Buffer,
  headers: Record<string, string> = { "content-type": "application/json" },
) => fetch(url, { method: "POST", body, headers });

describe("capture", () => {
  it("captures method, path, query, ordered headers and exact body bytes", async () => {
    const l = await lab();
    const res = await post(`${l.captureUrl}/stripe?x=1`, '{"a": 1}', {
      "content-type": "application/json",
      "X-Custom": "one",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    const id = res.headers.get("x-webhooklab-event-id")!;
    const req = l.store.get(id)!;
    expect(req).toMatchObject({
      method: "POST",
      url: "/webhooks/stripe?x=1",
      path: "/webhooks/stripe",
      endpoint: "default",
      kind: "captured",
      bodySize: 8,
    });
    expect(Buffer.from(req.body, "base64").toString()).toBe('{"a": 1}');
    expect(req.headers).toContainEqual(["X-Custom", "one"]);
    expect(req.response).toMatchObject({ status: 200, source: "mock" });
  });

  it("stores invalid JSON and binary payloads untouched", async () => {
    const l = await lab();
    const bin = Buffer.from([0, 1, 2, 255, 254]);
    const r1 = await post(l.captureUrl!, "{not json");
    const r2 = await post(l.captureUrl!, bin, { "content-type": "application/octet-stream" });
    expect(
      Buffer.from(l.store.get(r1.headers.get("x-webhooklab-event-id")!)!.body, "base64").toString(),
    ).toBe("{not json");
    expect(
      Buffer.from(l.store.get(r2.headers.get("x-webhooklab-event-id")!)!.body, "base64"),
    ).toEqual(bin);
  });

  it("returns 404 for unknown paths without recording", async () => {
    const l = await lab();
    const res = await post(l.captureUrl!.replace("/webhooks", "/other"), "{}");
    expect(res.status).toBe(404);
    expect(l.store.list().total).toBe(0);
  });

  it("routes by longest matching endpoint path", async () => {
    const l = await lab({
      endpoints: [
        { name: "all", path: "/webhooks" },
        { name: "gh", path: "/webhooks/github", response: { status: 202 } },
      ],
    });
    const res = await post(`${l.captureUrl}/github`, "{}");
    expect(res.status).toBe(202);
    expect(l.store.list().items[0]!.endpoint).toBe("gh");
  });

  it("enforces the body size limit with 413", async () => {
    const l = await lab({ maxBodyBytes: 1024 });
    const res = await post(l.captureUrl!, "x".repeat(5000));
    expect(res.status).toBe(413);
    expect(l.store.list().items[0]).toMatchObject({ status: 413 });
  });

  it("applies custom responses, delays and simulated failures", async () => {
    const l = await lab(
      {
        endpoints: [
          {
            name: "d",
            path: "/webhooks",
            delayMs: 120,
            response: { status: 201, body: "created", headers: { "content-type": "text/plain" } },
            simulateFailure: { rate: 0.5, status: 503 },
          },
        ],
      },
      {
        random: (() => {
          let i = 0;
          return () => (i++ % 2 === 0 ? 0.9 : 0.1);
        })(),
      },
    );
    const t0 = performance.now();
    const ok = await post(l.captureUrl!, "{}");
    expect(performance.now() - t0).toBeGreaterThanOrEqual(100);
    expect([ok.status, await ok.text()]).toEqual([201, "created"]);
    const fail = await post(l.captureUrl!, "{}");
    expect(fail.status).toBe(503);
    expect(l.store.list({ status: "5xx" }).items[0]).toMatchObject({ status: 503 });
  });

  it("handles concurrent requests without losing any", async () => {
    const l = await lab();
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => post(l.captureUrl!, JSON.stringify({ i }))),
    );
    const ids = l.store.list({ limit: 100 }).items.map((s) => s.id);
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
  });
});

describe("signature verification", () => {
  const cfg = (enforce: boolean): ConfigInput => ({
    endpoints: [
      {
        name: "stripe",
        path: "/webhooks",
        signature: { provider: "stripe", secretEnv: "STRIPE_WEBHOOK_SECRET", enforce },
      },
    ],
  });
  const env = { STRIPE_WEBHOOK_SECRET: "whsec_test" };

  it("records valid and invalid signatures", async () => {
    const l = await lab(cfg(false), { env });
    const body = '{"type":"invoice.paid"}';
    await post(l.captureUrl!, body, {
      "content-type": "application/json",
      ...sign("stripe", { body, secret: "whsec_test" }),
    });
    await post(l.captureUrl!, body, {
      "content-type": "application/json",
      "stripe-signature": "t=1,v1=bad",
    });
    const [bad, good] = l.store.list().items;
    expect(good!.signatureValid).toBe(true);
    expect(bad!.signatureValid).toBe(false);
  });

  it("rejects invalid signatures with 401 when enforced", async () => {
    const l = await lab(cfg(true), { env });
    expect((await post(l.captureUrl!, "{}", { "stripe-signature": "t=1,v1=bad" })).status).toBe(
      401,
    );
  });

  it("reports a missing secret instead of passing", async () => {
    const l = await lab(cfg(false), { env: {} });
    await post(l.captureUrl!, "{}");
    expect(l.store.get(l.store.list().items[0]!.id)!.signature).toMatchObject({
      valid: false,
      reason: "STRIPE_WEBHOOK_SECRET is not set",
    });
  });
});

describe("forwarding and replay", () => {
  it("forwards to the upstream app and relays its response", async () => {
    const app = await upstream(200);
    const l = await lab({
      endpoints: [{ name: "app", path: "/webhooks", forward: `${app.url}/api/webhooks` }],
    });
    const res = await post(`${l.captureUrl}/extra?q=1`, '{"hello":"world"}', {
      "content-type": "application/json",
      "x-test": "1",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-upstream")).toBe("yes");
    expect(app.received[0]).toMatchObject({ method: "POST", url: "/api/webhooks/extra?q=1" });
    expect(app.received[0]!.headers["x-test"]).toBe("1");
    expect(app.received[0]!.body.toString()).toBe('{"hello":"world"}');
    expect(l.store.list().items[0]).toMatchObject({ status: 200 });
  });

  it("records upstream errors and returns 502 when the app is down", async () => {
    const l = await lab({
      endpoints: [{ name: "app", path: "/webhooks", forward: "http://127.0.0.1:1/down" }],
    });
    const res = await post(l.captureUrl!, "{}");
    expect(res.status).toBe(502);
    expect(l.store.get(l.store.list().items[0]!.id)!.response).toMatchObject({
      status: 502,
      source: "error",
    });
  });

  it("replays exact bytes and headers, marked as a replay", async () => {
    const app = await upstream(500);
    const l = await lab({ endpoints: [{ name: "app", path: "/webhooks", forward: app.url }] });
    const res = await post(l.captureUrl!, '{"n":1}', {
      "content-type": "application/json",
      "x-sig": "abc",
    });
    const id = res.headers.get("x-webhooklab-event-id")!;
    const replay = await l.replay(id);
    expect(replay).toMatchObject({
      kind: "replay",
      replayOf: id,
      replayTarget: app.url,
      response: { status: 500 },
    });
    expect(app.received).toHaveLength(2);
    expect(app.received[1]!.body.toString()).toBe('{"n":1}');
    expect(app.received[1]!.headers["x-sig"]).toBe("abc");
    expect(app.received[1]!.headers["x-webhooklab-replay-of"]).toBe(id);
    expect(l.store.get(id)!.kind).toBe("captured");
    expect(l.store.list({ kind: "replay" }).total).toBe(1);
  });

  it("re-signs replays with a fresh timestamp when asked", async () => {
    const app = await upstream(200);
    const env = { S: "whsec_x" };
    const l = await lab(
      {
        endpoints: [
          {
            name: "app",
            path: "/webhooks",
            forward: app.url,
            signature: { provider: "stripe", secretEnv: "S" },
          },
        ],
      },
      { env },
    );
    const body = "{}";
    const res = await post(
      l.captureUrl!,
      body,
      sign("stripe", { body, secret: "whsec_x", timestamp: 1000 }),
    );
    await l.replay(res.headers.get("x-webhooklab-event-id")!, { resign: true });
    const fresh = String(app.received[1]!.headers["stripe-signature"]);
    expect(fresh).not.toContain("t=1000,");
  });

  it("refuses replays without a target and with non-http targets", async () => {
    const l = await lab();
    const id = (await post(l.captureUrl!, "{}")).headers.get("x-webhooklab-event-id")!;
    await expect(l.replay(id)).rejects.toMatchObject({ code: "WL_NO_REPLAY_TARGET" });
    await expect(l.replay(id, { target: "file:///etc/passwd" })).rejects.toMatchObject({
      code: "WL_INVALID_TARGET",
    });
    await expect(l.replay("evt_doesnotexist0000000000")).rejects.toMatchObject({
      code: "WL_NOT_FOUND",
    });
  });
});

describe("retention and persistence", () => {
  it("keeps at most maxRequests, deleting the oldest", async () => {
    const config = parseConfig({
      port: 0,
      dashboard: { enabled: false },
      retention: { maxRequests: 3, maxAgeHours: 0 },
    });
    const dir = mkdtempSync(join(tmpdir(), "wl-"));
    const store = new FileRequestStore(dir, config.retention);
    const l = await startWebhookLab({ config, store });
    labs.push(l);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push((await post(l.captureUrl!, String(i))).headers.get("x-webhooklab-event-id")!);
    expect(store.list().items.map((s) => s.id)).toEqual(ids.slice(2).reverse());
    // A second store instance (e.g. the `requests` CLI) reads the same files.
    expect(new FileRequestStore(dir, config.retention).list().total).toBe(3);
  });

  it("prunes by age, both on save and on a later sweep", () => {
    const store = new MemoryRequestStore({ maxRequests: 100, maxAgeHours: 1 });
    const record = (id: string, ageMs: number) => ({
      id,
      endpoint: "d",
      method: "POST",
      url: "/",
      path: "/",
      headers: [] as Array<[string, string]>,
      body: "",
      bodySize: 0,
      bodyTruncated: false,
      receivedAt: new Date(Date.now() - ageMs).toISOString(),
      kind: "captured" as const,
    });
    store.save(record("evt_00000000100000000000", 7_200_000));
    expect(store.list().total).toBe(0); // already older than the limit when saved
    store.save(record("evt_00000000200000000000", 0));
    expect(store.prune(Date.now() + 2 * 3_600_000)).toBe(1);
    expect(store.list().total).toBe(0);
  });

  it("rejects path-traversal ids", () => {
    const store = new FileRequestStore(mkdtempSync(join(tmpdir(), "wl-")), {
      maxRequests: 10,
      maxAgeHours: 0,
    });
    expect(store.get("../../etc/passwd")).toBeUndefined();
    expect(store.delete("..\\secrets")).toBe(false);
  });
});

describe("dashboard API security", () => {
  it("requires the token, then works with the cookie it sets", async () => {
    const l = await lab();
    const base = l.dashboardUrl!;
    expect((await fetch(`${base}api/requests`)).status).toBe(401);
    expect((await fetch(`${base}?token=wrong`, { redirect: "manual" })).status).toBe(401);
    const login = await fetch(l.dashboardLoginUrl!, { redirect: "manual" });
    expect(login.status).toBe(302);
    const cookie = login.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const ok = await fetch(`${base}api/requests`, { headers: { cookie: cookie.split(";")[0]! } });
    expect(ok.status).toBe(200);
  });

  it("blocks state changes without the anti-CSRF header or from foreign origins", async () => {
    const l = await lab();
    const id = (await post(l.captureUrl!, "{}")).headers.get("x-webhooklab-event-id")!;
    const auth = { authorization: `Bearer ${l.token}` };
    expect(
      (await fetch(`${l.dashboardUrl}api/requests/${id}`, { method: "DELETE", headers: auth }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${l.dashboardUrl}api/requests/${id}`, {
          method: "DELETE",
          headers: { ...auth, "x-webhooklab": "1", origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${l.dashboardUrl}api/requests/${id}`, {
          method: "DELETE",
          headers: { ...auth, "x-webhooklab": "1" },
        })
      ).status,
    ).toBe(200);
  });

  it("rejects requests with an unexpected Host header (DNS rebinding)", async () => {
    const l = await lab();
    const { port } = new URL(l.dashboardUrl!);
    const status = await new Promise<number>((resolve) => {
      const r = rawRequest(
        {
          host: "127.0.0.1",
          port,
          path: "/api/info",
          headers: { host: `attacker.example:${port}`, authorization: `Bearer ${l.token}` },
        },
        (res) => resolve(res.statusCode!),
      );
      r.end();
    });
    expect(status).toBe(421);
  });

  it("serves list, detail, export and compare endpoints", async () => {
    const l = await lab();
    const a = (await post(l.captureUrl!, '{"v":1,"same":true}')).headers.get(
      "x-webhooklab-event-id",
    )!;
    const b = (await post(l.captureUrl!, '{"v":2,"same":true}')).headers.get(
      "x-webhooklab-event-id",
    )!;
    const h = { authorization: `Bearer ${l.token}` };
    const list = (await (
      await fetch(`${l.dashboardUrl}api/requests?search=%22v%22:2`, { headers: h })
    ).json()) as { items: Array<{ id: string }> };
    expect(list.items.map((s) => s.id)).toEqual([b]);
    const curl = await (
      await fetch(`${l.dashboardUrl}api/requests/${a}/export?format=curl`, { headers: h })
    ).text();
    expect(curl).toContain("curl -X POST");
    const cmp = (await (
      await fetch(`${l.dashboardUrl}api/compare?a=${a}&b=${b}`, { headers: h })
    ).json()) as { body: { changes: unknown[] } };
    expect(cmp.body.changes).toEqual([{ path: "$.v", kind: "changed", before: 1, after: 2 }]);
  });

  it("pushes live updates over an authenticated WebSocket only", async () => {
    const l = await lab();
    const wsUrl = l.dashboardUrl!.replace("http", "ws") + "api/live";
    const origin = l.dashboardUrl!.slice(0, -1);
    const rejected = await new Promise<number>((resolve) => {
      const ws = new WebSocket(wsUrl, { origin });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode!));
      ws.on("open", () => resolve(101));
    });
    expect(rejected).toBe(401);
    const ws = new WebSocket(wsUrl, {
      origin,
      headers: { cookie: `wl_token=${encodeURIComponent(l.token)}` },
    });
    await new Promise((r) => ws.on("open", r));
    const message = new Promise<{ type: string; summary: { path: string } }>((r) =>
      ws.on("message", (d) => r(JSON.parse(String(d)))),
    );
    await post(`${l.captureUrl}/live`, "{}");
    expect(await message).toMatchObject({ type: "saved", summary: { path: "/webhooks/live" } });
    ws.close();
  });
});

describe("shutdown", () => {
  it("closes both listeners", async () => {
    const l = await lab();
    const capture = l.captureUrl!;
    await l.close();
    labs.splice(labs.indexOf(l), 1);
    await expect(post(capture, "{}")).rejects.toThrow();
  });
});
