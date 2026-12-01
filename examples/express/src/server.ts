import { createApp } from "./app.js";

const secret = process.env.STRIPE_WEBHOOK_SECRET;
if (!secret) {
  console.error(
    "Set STRIPE_WEBHOOK_SECRET (any value works for local testing with `webhooklab sign stripe`).",
  );
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
createApp(secret).listen(port, () => {
  console.log(`Example API on http://localhost:${port}`);
  console.log(`Try: curl -H "x-user: eve" http://localhost:${port}/posts`);
});
