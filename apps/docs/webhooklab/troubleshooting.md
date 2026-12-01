# WebhookLab troubleshooting

**Signature always invalid.**
Check that the secret matches the provider's endpoint secret (Stripe CLI and dashboard endpoints have different secrets). If your app verifies after WebhookLab forwards, make sure it uses the raw body. For replays of Stripe, Slack or Standard Webhooks events older than 5 minutes, use `replay --resign`.

**`EADDRINUSE` / "Port already in use".**
Another process uses 8787 or 8788. Use `--port` / `--dashboard-port`, or `0` for a random port.

**Forwarded requests return 502.**
Your app is not reachable at the `forward` URL. The recorded response shows the network error (for example `ECONNREFUSED`).

**The dashboard says "Open the dashboard using the link printed…".**
The cookie is missing or the server restarted with a new token. Use the latest link, or set `dashboard.tokenEnv` for a stable token.

**421 "Host not allowed".**
You opened the dashboard through a hostname it does not know (for example via a proxy). The dashboard is meant for local access. Open it at `http://localhost:<port>`.

**Requests are missing from `webhooklab requests`.**
Check retention (`maxRequests`, `maxAgeHours`) and that you run the command in the same directory (or with the same config) as `listen`. With `--no-persist`, nothing is written to disk.
