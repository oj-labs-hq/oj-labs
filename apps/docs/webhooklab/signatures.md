# Webhook signatures

`@oj-labs/webhooklab/signatures` verifies and generates signatures. Use it in your application, independently of the CLI.

```ts
import { verify, sign } from "@oj-labs/webhooklab/signatures";

const result = verify("github", {
  headers: req.headers,
  body: rawBody,
  secret: process.env.GITHUB_WEBHOOK_SECRET!,
});
// { valid: true } or { valid: false, reason: "signature mismatch" }

const headers = sign("stripe", { body: JSON.stringify(event), secret: "whsec_test" });
```

| Provider   | Headers                                                      | Scheme                                                                                                        |
| ---------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `stripe`   | `Stripe-Signature: t=…,v1=…`                                 | HMAC-SHA256 of `timestamp.body`, hex; timestamp tolerance                                                     |
| `github`   | `X-Hub-Signature-256: sha256=…`                              | HMAC-SHA256 of body, hex                                                                                      |
| `paystack` | `x-paystack-signature`                                       | HMAC-SHA512 of body, hex                                                                                      |
| `shopify`  | `X-Shopify-Hmac-Sha256`                                      | HMAC-SHA256 of body, base64                                                                                   |
| `slack`    | `X-Slack-Signature: v0=…`, `X-Slack-Request-Timestamp`       | HMAC-SHA256 of `v0:ts:body`; timestamp tolerance                                                              |
| `standard` | `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,…` | [Standard Webhooks](https://www.standardwebhooks.com/) (Svix, Resend, …); `whsec_` secrets are base64-decoded |
| `hmac`     | configurable                                                 | `{ header, algorithm: sha1\|sha256\|sha512, encoding: hex\|base64, prefix }`                                  |

Details:

- **Use the raw body.** Parsing and re-serialising JSON changes whitespace and key order, so verification fails. In Express use `express.raw()`; in Next.js `await request.text()`.
- `headers` accepts a plain object (case-insensitive), a `Headers` instance or an array of pairs.
- Comparisons are constant-time. Default timestamp tolerance is 300 seconds (`toleranceSeconds`).
- `detectProvider(headers)` guesses the provider from headers (for display only, never for security).
