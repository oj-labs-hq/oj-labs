# QueueLens

QueueLens is a self-hosted dashboard and API for background jobs. It connects to BullMQ on Redis, discovers your queues, and shows what is waiting, running, delayed, failed and completed, how long jobs take, how often they fail, and which workers are connected. Admins can retry, promote and remove jobs and pause queues; QueueLens reports success only after BullMQ confirms the new state.

![QueueLens overview with throughput chart and queue table](/screenshots/queuelens-dashboard.png){.product-shot}

## Quick start

```bash
npx @oj-labs/queuelens start --redis redis://localhost:6379
```

Open the link printed at startup (it contains the admin token). To try it without Redis:

```bash
npx @oj-labs/queuelens start --demo
```

Demo mode runs an in-memory queue with three synthetic workloads (`emails`, `reports`, `webhooks`). It exists only to explore the UI and is labelled "Demo data" in the dashboard.

## BullMQ versions

QueueLens works with BullMQ 5 and BullMQ 6 and detects the installed major at startup. With BullMQ 6, install `ioredis` next to it (`npm install bullmq ioredis`); BullMQ 6 no longer pulls it in.

BullMQ 6 removed the `paused` job state: jobs in a paused queue stay in `waiting`. QueueLens keeps one meaning on both majors: while a queue is paused, its pending jobs are counted, listed and shown as **paused**, and once it resumes they are **waiting** again. On ioredis 6, which defaults to RESP3, QueueLens connects with `protocol: 2`.

## Dashboard

- **Overview**: waiting, active, delayed and failed totals, 60-minute throughput and p95 processing time, failure rate, queue table, firing alerts and backend outages.
- **Queue**: counts, throughput, jobs by state with search (name, id, error), pause/resume, retry all failed.
- **Job**: id, queue, name, state, payload (per visibility policy), created/started/finished times, processing time, attempts, error and stack trace, return value, logs, and the execution history QueueLens observed (waiting → active → failed → waiting → active → completed).
- **Workers**: connected workers per queue with address, connection age and idle time.
- **Settings**: session role, payload mode, connection status and latency.

The sidebar collapses to an icon rail (queues appear as monograms, with a red dot when they have failed jobs). Use the panel button in the header or press <kbd>[</kbd>. The choice is remembered per browser.

## What QueueLens will not pretend

- **Active jobs cannot be cancelled** from outside the worker in BullMQ; the remove button is disabled for active jobs.
- **Retries are confirmed** by re-reading the job. If BullMQ does not move it, you see "BullMQ did not confirm the retry; job is …" and HTTP 409.
- **Execution history** only includes events observed while QueueLens was running; older attempts are visible through BullMQ's attempt count and stack traces.

Next: [CLI reference](./cli) · [Configuration](./configuration) · [Deployment](./deployment) · [HTTP API & SDK](./api)
