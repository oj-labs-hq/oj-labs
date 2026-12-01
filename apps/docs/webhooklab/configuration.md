# WebhookLab configuration

`webhooklab.config.json`:

```json
{
  "port": 8787,
  "host": "127.0.0.1",
  "endpoints": [
    {
      "name": "stripe",
      "path": "/webhooks/stripe",
      "forward": "http://localhost:3000/api/webhooks/stripe",
      "signature": { "provider": "stripe", "secretEnv": "STRIPE_WEBHOOK_SECRET", "enforce": false }
    },
    {
      "name": "partner",
      "path": "/webhooks/partner",
      "response": {
        "status": 202,
        "headers": { "content-type": "application/json" },
        "body": "{\"ok\":true}"
      },
      "delayMs": 500,
      "simulateFailure": { "rate": 0.2, "status": 503 }
    }
  ],
  "dashboard": { "enabled": true, "port": 8788, "host": "127.0.0.1" },
  "retention": { "maxRequests": 1000, "maxAgeHours": 72 },
  "storage": { "dir": ".webhooklab", "persist": true },
  "maxBodyBytes": 10485760
}
```

| Key                                      | Description                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `endpoints[].path`                       | Path prefix; the longest matching prefix wins                                                             |
| `endpoints[].forward`                    | Forward and relay; when unset, `response` is returned                                                     |
| `endpoints[].signature.enforce`          | Reject invalid signatures with 401 instead of only recording the result                                   |
| `endpoints[].signature.toleranceSeconds` | Timestamp tolerance for Stripe, Slack and Standard Webhooks (default 300)                                 |
| `dashboard.tokenEnv`                     | Environment variable holding a fixed dashboard token (otherwise a random token per run)                   |
| `retention`                              | Oldest requests beyond `maxRequests`, or older than `maxAgeHours` (`0` disables age pruning), are deleted |
| `maxBodyBytes`                           | Larger bodies are rejected with 413 and recorded as truncated                                             |

Requests are stored as one JSON file each in `.webhooklab/requests/`. Add `.webhooklab/` to `.gitignore`, because captured payloads often contain personal data.
