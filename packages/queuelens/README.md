<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark-on-dark.svg" />
    <img src="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark.svg" width="56" alt="OJ Labs" />
  </picture>
</p>

# QueueLens

**Self-hosted observability for background jobs.** See queues, workers, waiting/active/delayed/failed/completed jobs, processing times and failure rates for BullMQ on Redis; retry, promote and remove jobs; get alerts when things go wrong.

```bash
npx @oj-labs/queuelens start --redis redis://localhost:6379
npx @oj-labs/queuelens start --demo      # explore with an in-memory demo workload, no Redis needed
```

## Features

- Queue discovery (SCAN, never KEYS), job counts per state, paused state and worker counts
- Job search and inspection: payload, attempts, timestamps, processing time, error and stack trace, logs, and the execution history QueueLens observed
- Actions: retry failed jobs, retry all failed, promote delayed jobs, remove jobs, pause/resume queues. **Success is reported only after BullMQ confirms the new state.** Active jobs cannot be cancelled from outside the worker, and the UI says so.
- Per-minute throughput, failure rate and p50/p95 processing time, kept in memory or in PostgreSQL
- Alerts (failed count, failure rate, backlog, no workers, Redis down) to any webhook (Slack/Discord-compatible payload) with cooldowns
- Multiple applications (Redis instances / prefixes) in one dashboard
- Live updates over WebSocket
- Typed `QueueLensClient` SDK for scripts and CI gates

## Security defaults

- **Payload values are hidden by default** (`payloads: "keys"` shows structure only). Opt in to `redacted` or `full`.
- Binds to loopback by default. Viewer and admin tokens; retry/remove/pause need the admin token and pass CSRF checks.
- Redis connections use `enableOfflineQueue: false`, so an outage shows up immediately in the UI instead of hanging requests. The other apps keep working, and `/healthz` reports per-app connectivity.

## Configuration (`queuelens.config.json`)

```json
{
  "port": 9300,
  "apps": [{ "name": "api", "redisUrlEnv": "REDIS_URL", "prefix": "bull" }],
  "payloads": "keys",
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
      }
    ]
  }
}
```

## Docker

```bash
docker compose --profile queuelens up -d   # from the repository root: Redis, PostgreSQL, QueueLens, demo workers
```

Full documentation: [`apps/docs/queuelens`](../../apps/docs/queuelens/index.md). License: MIT.
