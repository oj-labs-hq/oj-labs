# @oj-labs/queuelens

## 0.2.0

### Minor Changes

- 7aab2ec: Support BullMQ 6 alongside BullMQ 5. The `bullmq` peer range is now `^5.0.0 || ^6.0.0` and `ioredis` is `^5.4.0 || ^6.0.0`. BullMQ 6 no longer installs ioredis, so install `ioredis` next to it; QueueLens reports `QL_DRIVER_MISSING` if it is absent. BullMQ 6 dropped the `paused` job state; QueueLens still shows the pending jobs of a paused queue as "paused" on both majors. QueueLens connects with RESP2 (`protocol: 2`) on ioredis 6. The in-memory adapter now also reports those jobs as "paused" and stops listing them under "waiting".

## 0.1.1

### Patch Changes

- Published through npm Trusted Publishing (OIDC) with provenance; no npm token is used in the release pipeline.

## 0.1.0

- Initial release.
