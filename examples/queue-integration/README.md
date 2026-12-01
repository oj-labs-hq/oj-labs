# BullMQ + QueueLens example

A producer and two workers (`emails`, `reports`) with realistic latency and a 10% failure rate, observed by QueueLens.

```bash
docker compose up -d redis              # from the repository root
pnpm --filter @oj-labs/example-queue-integration worker
pnpm --filter @oj-labs/example-queue-integration producer
pnpm --filter @oj-labs/example-queue-integration queuelens
```

Open the dashboard link printed by the last command.

The integration test (`pnpm --filter @oj-labs/example-queue-integration test`) runs against real Redis when `REDIS_URL` is set and is skipped otherwise.
