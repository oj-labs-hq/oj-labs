# QueueLens CLI

Global options: `-c, --config <file>`, `--no-color`, `-v, --version`, `-h, --help`.

## `start`

| Option                            | Description                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `-r, --redis <url>`               | Redis URL (otherwise from the env var named in the config, default `REDIS_URL`) |
| `-q, --queues <a,b>`              | Explicit queues (default: discover with `SCAN <prefix>:*:meta`)                 |
| `--prefix <prefix>`               | BullMQ key prefix (default `bull`)                                              |
| `-p, --port <port>`               | HTTP port (default `9300`)                                                      |
| `--host <host>`                   | Bind address (default `127.0.0.1`)                                              |
| `--payloads keys\|redacted\|full` | Payload visibility                                                              |
| `--demo`                          | In-memory demo workload; no Redis needed                                        |

Prints per-app connection status, the admin dashboard link and the health check URL.

## `init`

Writes `queuelens.config.json` with one app, `keys` payload visibility and two alert rules.

## `status`, `jobs`, `retry`

These talk to a **running** server through its API:

```bash
export QUEUELENS_ADMIN_TOKEN=…   # printed by `start` (or the value you configured)
queuelens status                          # counts per queue; exit 1 if any app is disconnected
queuelens jobs emails --state failed -n 50
queuelens retry emails 1234
```

Options: `--url` (default `http://localhost:9300`), `--token-env` (default `QUEUELENS_ADMIN_TOKEN`), `-a/--app` (default `default`).
