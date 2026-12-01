# QueueLens HTTP API and SDK

All `/api` endpoints need `Authorization: Bearer <token>` (or the dashboard cookie). Mutating endpoints need the **admin** token and the header `x-queuelens: 1`.

| Method & path                                               | Description                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /healthz`                                              | Unauthenticated. `{ ok, apps: [{ name, connected }] }`, 503 if any app is down |
| `GET /api/session`                                          | Role, version, mode (`live`/`demo`), payload visibility                        |
| `GET /api/overview`                                         | Apps with queue counts, alert states, last-hour metrics                        |
| `GET /api/metrics?app&queue&range=<minutes>`                | Per-minute points: completed, failed, waiting, active, delayed, p50, p95, avg  |
| `GET /api/queues/:app/:queue`                               | Counts, paused, workers                                                        |
| `GET /api/queues/:app/:queue/jobs?state&start&limit&search` | Job summaries (search scans up to 1,000 jobs of that state)                    |
| `GET /api/jobs/:app/:queue/:id`                             | Job detail plus execution history                                              |
| `POST /api/jobs/:app/:queue/:id/retry\|remove\|promote`     | Admin. 200 when confirmed, 409 with the real state otherwise                   |
| `POST /api/queues/:app/:queue/pause\|resume\|retry-failed`  | Admin                                                                          |
| `GET /api/workers/:app`                                     | Workers across the app's queues                                                |
| `GET /api/alerts`                                           | Alert states                                                                   |
| `WS /api/live`                                              | `queue-event`, `polled` and `alert` messages                                   |

Status codes: 401 unauthenticated, 403 not admin or failed CSRF check, 404 unknown app, queue or job, 409 action not possible, 501 unsupported by the adapter, 503 backend unavailable.

## SDK

```ts
import { QueueLensClient } from "@oj-labs/queuelens";

const ql = new QueueLensClient({
  url: "http://localhost:9300",
  token: process.env.QUEUELENS_VIEWER_TOKEN!,
});
const failed = await ql.jobs("api", "emails", "failed", { limit: 100 });
if (failed.length > 50) throw new Error("Too many failed email jobs; aborting deploy");
```

Methods: `overview()`, `queue(app, queue)`, `jobs(app, queue, state, { start, limit, search })`, `job(app, queue, id)`, `retry(app, queue, id)`, `metrics({ app, queue, rangeMinutes })`. Errors throw `QueueLensApiError` with `status` and `code`.

## Embedding and custom adapters

`startQueueLens({ config, apps })` accepts adapters directly. Implement `QueueAdapter` to support another queue system: declare `capabilities` honestly, re-read state after actions, and throw `QL_BACKEND_UNAVAILABLE` on connection failures. The contract tests in `packages/queuelens/test/queuelens.test.ts` define the expected behaviour.
