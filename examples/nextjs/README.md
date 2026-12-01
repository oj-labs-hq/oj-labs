# Next.js example

`app/api/webhooks/stripe/route.ts` verifies Stripe webhook signatures with `@oj-labs/webhooklab/signatures`.

The tests call the route handler directly (`pnpm --filter @oj-labs/example-nextjs test`); they verify the handler's logic, not Next.js routing. Next.js itself is not installed in this monorepo to keep installs small. To run it as a real app, copy `app/api/webhooks/stripe/route.ts` into a Next.js project, or:

```bash
cd examples/nextjs
npm install next react react-dom
npx next dev
```

Then point WebhookLab at it while developing:

```bash
npx @oj-labs/webhooklab listen --forward http://localhost:3000/api/webhooks/stripe
```
