# WebhookLab

WebhookLab gives you a local endpoint for webhooks. It records every request exactly as received, optionally forwards it to your app and relays the response, and lets you inspect, search, compare, export and replay requests from the CLI or a live dashboard. It is local-first: no account, no cloud relay, and payloads never leave your machine.

<img class="product-shot" src="/screenshots/webhooklab-dashboard.png" alt="WebhookLab dashboard showing a request list and a formatted JSON payload" />

## Quick start

```bash
npx @oj-labs/webhooklab listen --forward http://localhost:3000/api/webhooks
```

Point your provider (or a tunnel) at `http://localhost:8787/webhooks`. Each request appears in the terminal and in the dashboard link printed at startup.

Common setups:

```bash
# Mock endpoint returning 202 after 2s (test your sender's timeout handling)
webhooklab listen --status 202 --delay 2000

# Fail 30% of deliveries with 500 (test your sender's retries)
webhooklab listen --fail-rate 0.3

# Verify Stripe signatures on capture
STRIPE_WEBHOOK_SECRET=whsec_… webhooklab listen --verify stripe --secret-env STRIPE_WEBHOOK_SECRET

# Pipe requests as JSON lines into other tools
webhooklab listen --json | jq .
```

## Receiving webhooks from the internet

WebhookLab does not include a tunnel. Use one you trust (Cloudflare Tunnel, ngrok, Tailscale Funnel) and point it at the **capture** port only:

```bash
webhooklab listen --host 127.0.0.1 --port 8787
cloudflared tunnel --url http://localhost:8787
```

The dashboard runs on a separate loopback-only port, so the tunnel never exposes it.

## Replay

```bash
webhooklab replay evt_0m3kq… --to http://localhost:3000/api/webhooks
```

Replays send the original method, headers and body bytes, add `x-webhooklab-replay-of: <original id>`, and are recorded as separate `replay` events linked to the original. Providers with timestamped signatures (Stripe, Slack, Standard Webhooks) reject old timestamps; `--resign` re-signs the body with a fresh timestamp using the endpoint's configured secret.

## Fixtures for tests

```bash
webhooklab export evt_0m3kq… -o test/fixtures/checkout-completed.json
webhooklab export evt_0m3kq… -f curl
```

A fixture contains method, URL, ordered headers and the exact body (`bodyEncoding: "base64"` for binary payloads).

Next: [CLI reference](./cli) · [Configuration](./configuration) · [Signatures](./signatures) · [Dashboard & API](./dashboard)
