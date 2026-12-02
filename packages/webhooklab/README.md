<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark-on-dark.svg" />
    <img src="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark.svg" width="56" alt="OJ Labs" />
  </picture>
</p>

# WebhookLab

**Local-first webhook debugging.** Capture webhooks from Stripe, Paystack, GitHub, Shopify, Slack or your own services; inspect headers and payloads; forward them to your app; replay them byte for byte; verify and generate signatures. No account and no cloud relay.

```bash
npx @oj-labs/webhooklab listen --forward http://localhost:3000/api/webhooks
```

```
WebhookLab

Local endpoint is ready.

Listening on:
  http://localhost:8787/webhooks

Forwarding to:
  http://localhost:3000/api/webhooks

Dashboard:
  http://localhost:8788/?token=…

Waiting for webhook events... (Ctrl+C to stop)

10:42:01  POST   /webhooks  200  41ms  evt_…
           {"id":"evt_1Q…","type":"checkout.session.completed", …
```

## Commands

| Command                                 | What it does                                                                                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listen`                                | Start the capture endpoint (+ dashboard). Flags: `--port`, `--path`, `--forward`, `--status`, `--delay`, `--fail-rate`, `--verify <provider>`, `--no-persist`, `--json` |
| `requests`                              | List captured requests (`--method`, `--status 5xx`, `--search`, `--replays`, `--json`)                                                                                  |
| `inspect <id>`                          | Show headers, body, signature result and response (`--raw`, `--json`). Accepts unique id suffixes                                                                       |
| `replay <id> [--to url] [--resign]`     | Re-send with identical headers and body; recorded as a separate, linked replay                                                                                          |
| `export <id> [-f json\|curl\|http]`     | Export a reproducible fixture, curl command or `.http` request                                                                                                          |
| `diff <a> <b>`                          | Compare two requests (headers and structural JSON diff)                                                                                                                 |
| `sign <provider> -d '{…}' [--send url]` | Generate correct signature headers for testing your handler                                                                                                             |
| `dashboard`                             | Open the dashboard for stored requests without capturing                                                                                                                |
| `init`, `clear --yes`                   | Create a config; delete stored requests                                                                                                                                 |

## Signatures

Supported providers: `stripe`, `github`, `paystack`, `shopify`, `slack`, `standard` (Standard Webhooks / Svix) and a configurable generic `hmac`. Use them in your app too:

```ts
import { verify } from "@oj-labs/webhooklab/signatures";

const result = verify("stripe", {
  headers: request.headers,
  body: rawBody,
  secret: process.env.STRIPE_WEBHOOK_SECRET!,
});
if (!result.valid) return new Response(result.reason, { status: 400 });
```

Comparisons are constant-time and timestamped schemes reject stale signatures (5-minute default tolerance).

## Security

- Capture binds to `127.0.0.1` by default. Expose it deliberately with `--host 0.0.0.0`, e.g. behind a tunnel.
- The dashboard runs on a **separate, loopback-only port**, so exposing the capture port never exposes the dashboard. It needs a per-run token, exchanged for an HttpOnly, SameSite=Strict cookie, and checks the Host header (DNS rebinding), Origin and an anti-CSRF header on every state change.
- Requests are stored under `.webhooklab/` (add it to `.gitignore`) with configurable retention (default 1,000 requests or 72 hours), or in memory only with `--no-persist`.
- Signing secrets come from environment variables, never from config files or CLI arguments.

Full documentation: [`apps/docs/webhooklab`](../../apps/docs/webhooklab/index.md). License: MIT.
