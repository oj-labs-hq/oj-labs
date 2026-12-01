# Dashboard and HTTP API

The dashboard shows live incoming requests, endpoints with counts, search and filters (method, status class, full-text across path, headers and body), request details (formatted JSON with highlighting, raw headers, the recorded response, signature result), replay with an editable target, curl/fixture export, side-by-side comparison of two requests, and deletion.

The endpoint sidebar collapses to a compact rail of endpoint monograms (hover for path, target and signature provider). Use the panel button in the top bar or press <kbd>[</kbd>. The choice is remembered per browser.

## Access control

The dashboard can replay and delete requests and shows payloads, so it is protected even on localhost:

- It listens on its **own port**, bound to `127.0.0.1` by default.
- Each run generates a random token (or uses `dashboard.tokenEnv`). The printed link contains it once; the server exchanges it for an `HttpOnly; SameSite=Strict` cookie and redirects to remove it from the URL.
- Requests whose `Host` header is not the dashboard's own address are rejected with 421, which blocks DNS-rebinding attacks.
- Mutating requests need the `x-webhooklab: 1` header and a same-origin `Origin`, so cross-site pages cannot trigger replays.
- The WebSocket upgrade checks the cookie, Host and Origin.
- Responses carry a strict Content-Security-Policy, `X-Frame-Options: DENY` and `nosniff`.

## HTTP API

All endpoints need the cookie or `Authorization: Bearer <token>`.

| Method & path                                                       | Description                                                 |
| ------------------------------------------------------------------- | ----------------------------------------------------------- |
| `GET /api/info`                                                     | Version, capture URL, endpoints, retention                  |
| `GET /api/requests?endpoint&method&status&kind&search&limit&before` | Paginated summaries, newest first (`nextCursor` → `before`) |
| `GET /api/requests/:id`                                             | Full record                                                 |
| `DELETE /api/requests/:id` · `DELETE /api/requests`                 | Delete one / all                                            |
| `POST /api/requests/:id/replay` `{ target?, resign? }`              | Replay; returns the new replay record                       |
| `GET /api/requests/:id/export?format=json\|curl\|http`              | Export                                                      |
| `GET /api/compare?a=…&b=…`                                          | Comparison                                                  |
| `GET /api/endpoints`                                                | Endpoint names with counts                                  |
| `WS /api/live`                                                      | Messages: `saved`, `updated`, `deleted`, `cleared`          |
