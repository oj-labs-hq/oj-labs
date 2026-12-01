import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sign } from "@oj-labs/webhooklab/signatures";
import { POST } from "../app/api/webhooks/stripe/route.js";

// Route handlers are plain (Request) => Response functions, so they can be tested without
// starting Next.js. This verifies the handler logic, not Next.js routing itself.
const secret = "whsec_nextjs_example";
beforeEach(() => void (process.env.STRIPE_WEBHOOK_SECRET = secret));
afterEach(() => void delete process.env.STRIPE_WEBHOOK_SECRET);

const request = (body: string, headers: Record<string, string>) =>
  new Request("http://localhost/api/webhooks/stripe", { method: "POST", body, headers });

describe("Stripe webhook route handler", () => {
  it("accepts a correctly signed event", async () => {
    const body = JSON.stringify({ type: "checkout.session.completed" });
    const res = await POST(request(body, sign("stripe", { body, secret })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, type: "checkout.session.completed" });
  });

  it("rejects a forged or modified event", async () => {
    const body = JSON.stringify({ type: "checkout.session.completed" });
    const res = await POST(
      request(body.replace("completed", "expired"), sign("stripe", { body, secret })),
    );
    expect(res.status).toBe(400);
  });

  it("fails safely when the secret is missing", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    expect((await POST(request("{}", {}))).status).toBe(500);
  });
});
