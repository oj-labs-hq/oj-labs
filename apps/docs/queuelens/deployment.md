# Deploying QueueLens

## Docker Compose (local or a single host)

From the repository root:

```bash
QUEUELENS_ADMIN_TOKEN=$(openssl rand -base64 24) docker compose --profile queuelens up -d --build
```

This starts Redis, PostgreSQL (persistent metrics), QueueLens on port 9300 and a demo producer/worker. The QueueLens container runs as a non-root user and has a health check on `/healthz`.

## Docker image

```bash
docker build -f packages/queuelens/Dockerfile -t oj-labs/queuelens .
docker run -p 9300:9300 \
  -e REDIS_URL=redis://redis.internal:6379 \
  -e QUEUELENS_ADMIN_TOKEN=… \
  oj-labs/queuelens
```

The image's default config (`packages/queuelens/docker/queuelens.config.json`) binds to `0.0.0.0` inside the container and reads `REDIS_URL`, `QUEUELENS_METRICS_DATABASE_URL` and `QUEUELENS_ALERT_WEBHOOK`. Mount your own file at `/app/queuelens.config.json` to change it. No image is published to a registry yet; build it yourself.

## Production checklist

- Put QueueLens behind your VPN or SSO proxy; do not expose it to the internet. Add the proxy hostname to `allowedHosts`.
- Set `QUEUELENS_ADMIN_TOKEN` (and optionally `QUEUELENS_VIEWER_TOKEN`) from your secret manager.
- Give it a Redis user that can read BullMQ keys and run BullMQ's scripts. Retry, remove and pause need write access; viewers never trigger writes.
- Keep `payloads: "keys"` unless your team is allowed to see job data.
- Point `/healthz` at your monitoring: it returns 503 when any Redis is unreachable.

## Behaviour during Redis outages

Dashboard connections use `enableOfflineQueue: false`, so commands fail immediately instead of queueing. The affected app shows as disconnected with the error, its queue endpoints return 503, other apps keep working, the `backend_down` alert fires, and everything recovers automatically on the next poll after Redis returns.
