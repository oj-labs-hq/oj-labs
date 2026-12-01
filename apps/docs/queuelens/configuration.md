# QueueLens configuration

`queuelens.config.json`:

```json
{
  "port": 9300,
  "host": "127.0.0.1",
  "allowedHosts": [],
  "apps": [
    { "name": "api", "redisUrlEnv": "REDIS_URL", "prefix": "bull" },
    { "name": "billing", "redisUrlEnv": "BILLING_REDIS_URL", "queues": ["invoices", "dunning"] }
  ],
  "payloads": "keys",
  "redactKeys": ["iban"],
  "pollIntervalSeconds": 5,
  "retention": { "metricsHours": 168 },
  "auth": { "viewerTokenEnv": "QUEUELENS_VIEWER_TOKEN", "adminTokenEnv": "QUEUELENS_ADMIN_TOKEN" },
  "metricsDatabaseUrlEnv": "QUEUELENS_METRICS_DATABASE_URL",
  "alerts": {
    "webhookUrlEnv": "QUEUELENS_ALERT_WEBHOOK",
    "rules": [
      {
        "name": "failures",
        "metric": "failed_count",
        "threshold": 10,
        "windowMinutes": 5,
        "cooldownMinutes": 30
      },
      {
        "name": "error-rate",
        "queue": "invoices",
        "metric": "failure_rate",
        "threshold": 0.05,
        "windowMinutes": 15
      },
      { "name": "backlog", "metric": "waiting", "threshold": 1000 },
      { "name": "idle", "metric": "no_workers" },
      { "name": "redis-down", "metric": "backend_down" }
    ]
  }
}
```

| Key                              | Description                                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps[].redisUrlEnv`             | **Name** of the env var holding the Redis URL (URLs never go in config files)                                                                                        |
| `apps[].queues`                  | Fixed queue list; omit to discover                                                                                                                                   |
| `payloads`                       | `keys` (default): structure and types only · `redacted`: values with sensitive keys masked (`password`, `token`, `secret`… plus `redactKeys`) · `full`: raw payloads |
| `allowedHosts`                   | Extra `Host` header values accepted, e.g. `"queues.internal:443"` behind a reverse proxy                                                                             |
| `auth.adminTokenEnv`             | Admin token (retry, remove, promote, pause). A random token is generated per run if unset.                                                                           |
| `auth.viewerTokenEnv`            | Optional read-only token                                                                                                                                             |
| `metricsDatabaseUrlEnv`          | PostgreSQL URL env var for persistent metrics (table `queuelens_metrics`, created automatically). In-memory when unset.                                              |
| `alerts.rules[].metric`          | `failed_count`, `failure_rate` (0–1), `waiting`, `no_workers`, `backend_down`                                                                                        |
| `alerts.rules[].cooldownMinutes` | Minimum time between repeated notifications for a firing alert (default 30)                                                                                          |

Alert notifications are POSTed as JSON with a `text` field, so Slack and Discord incoming webhooks accept them directly. Resolutions are sent too.
