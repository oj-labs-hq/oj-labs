# QueueLens troubleshooting

**`QL_REDIS_URL_MISSING`.** Pass `--redis`, set the variable named in `apps[].redisUrlEnv` (default `REDIS_URL`), or try `--demo`.

**`QL_REDIS_UNAVAILABLE` at startup.** Redis is unreachable or credentials are wrong. The password is never printed; check the URL in your environment.

**`QL_DRIVER_MISSING` with BullMQ 6.** BullMQ 6 no longer installs `ioredis`, which QueueLens uses to connect. Run `npm install ioredis` next to `bullmq`.

**No queues listed.** Discovery scans `<prefix>:*:meta`. If your app uses a custom BullMQ `prefix`, set `apps[].prefix` or `--prefix`. A queue appears once it has been created by a producer or worker. You can also list queues explicitly with `--queues`.

**Throughput charts are flat but jobs are processed.** Metrics come from recently finished jobs. If your queues use `removeOnComplete: true` (or `removeOnFail: true`), completed jobs disappear before QueueLens sees them. Keep a small history, e.g. `removeOnComplete: 1000`.

**Retry returns 409.** Only failed jobs can be retried, and the response shows the job's actual state. BullMQ also refuses to retry a job that is already being retried.

**Remove is disabled.** Active jobs are locked by a worker, and BullMQ cannot remove them. Wait for the job to finish or fail.

**421 "Host not allowed" behind a proxy.** Add the public `host:port` to `allowedHosts`.

**Payloads show `"<string>"`.** That is the default `payloads: "keys"` mode. Switch to `redacted` or `full` if appropriate.
