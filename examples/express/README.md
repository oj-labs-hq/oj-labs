# Express example

A small blog API showing two OJ Labs packages together:

- **PermissionKit** guards each route with roles (`reader`, `author`, `admin`) and an ownership policy (authors may edit only their own posts).
- **WebhookLab signatures** verify Stripe webhooks against the raw request body.

```bash
pnpm install
STRIPE_WEBHOOK_SECRET=whsec_local pnpm --filter @oj-labs/example-express start
```

Try it:

```bash
curl -H "x-user: eve" http://localhost:3000/posts            # 200 (reader)
curl -X POST -H "x-user: eve" http://localhost:3000/posts    # 403
```

Send a correctly signed test webhook with WebhookLab:

```bash
WEBHOOK_SECRET=whsec_local npx @oj-labs/webhooklab sign stripe \
  -d '{"type":"checkout.session.completed"}' --send http://localhost:3000/webhooks/stripe
```

Run the tests: `pnpm --filter @oj-labs/example-express test`.

Authentication is intentionally faked with an `x-user` header. Use your real session or JWT middleware in place of `subject`.
