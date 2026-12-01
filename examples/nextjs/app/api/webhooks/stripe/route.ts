import { verify } from "@oj-labs/webhooklab/signatures";

/**
 * Next.js App Router route handler. `request.text()` returns the raw body, which is what
 * signature verification needs. Do not call `request.json()` first.
 */
export async function POST(request: Request): Promise<Response> {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret)
    return Response.json({ error: "STRIPE_WEBHOOK_SECRET is not configured" }, { status: 500 });

  const body = await request.text();
  const result = verify("stripe", { headers: request.headers, body, secret });
  if (!result.valid)
    return Response.json({ error: `Invalid signature: ${result.reason}` }, { status: 400 });

  const event = JSON.parse(body) as { type: string; data?: unknown };
  switch (event.type) {
    case "checkout.session.completed":
      // fulfil the order here (idempotently: Stripe may deliver an event more than once)
      break;
    default:
      break;
  }
  return Response.json({ received: true, type: event.type });
}
