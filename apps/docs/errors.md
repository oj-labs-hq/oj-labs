# Error codes

Error codes are stable; messages may improve over time. CLIs print the code in brackets, e.g. `✖ Unknown environment "staging". [MG_UNKNOWN_ENVIRONMENT]`.

## MigrateGuard

| Code                                                   | Meaning                                                          | Exit |
| ------------------------------------------------------ | ---------------------------------------------------------------- | ---- |
| `MG_CONFIG_INVALID`                                    | Config file is not valid JSON or fails validation                | 2    |
| `MG_CONFIG_NOT_FOUND`                                  | `--config` path does not exist                                   | 2    |
| `MG_CONFIG_EXISTS`                                     | `init` would overwrite a config (use `--force`)                  | 2    |
| `MG_UNKNOWN_ENVIRONMENT`                               | `--environment` not in `environments`                            | 2    |
| `MG_UNKNOWN_RULE`                                      | `rules <id>` does not exist                                      | 2    |
| `MG_DB_URL_MISSING`                                    | Database required but the URL variable is unset                  | 2    |
| `MG_DB_DIALECT_MISMATCH`                               | URL scheme does not match `dialect`                              | 2    |
| `MG_DB_CONNECTION_FAILED`                              | Could not connect or open the database                           | 3    |
| `MG_DRIVER_MISSING`                                    | `pg` / `mysql2` not installed, or Node too old for `node:sqlite` | 3    |
| `MG_CUSTOM_RULE_INVALID`, `MG_CUSTOM_RULE_LOAD_FAILED` | A custom rule module is invalid or failed to import              | 3    |
| `MG_INVALID_REF`, `MG_GIT_FAILED`                      | `--since` ref invalid or git failed                              | 3    |

## WebhookLab

| Code                                                           | Meaning                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------- |
| `WL_CONFIG_INVALID`, `WL_CONFIG_NOT_FOUND`, `WL_CONFIG_EXISTS` | Configuration problems                                     |
| `WL_NOT_FOUND`                                                 | Unknown request id (or an ambiguous suffix)                |
| `WL_NO_REPLAY_TARGET`                                          | Replay without `--to` on an endpoint with no `forward` URL |
| `WL_INVALID_TARGET`                                            | Replay target is not an http(s) URL                        |
| `WL_RESIGN_UNAVAILABLE`                                        | `--resign` without a signature provider and secret         |
| `WL_NO_STORAGE`                                                | History commands with `storage.persist: false`             |
| `WL_SECRET_MISSING`, `WL_UNKNOWN_PROVIDER`                     | `sign` problems                                            |
| `WL_CONFIRM_REQUIRED`                                          | `clear` without `--yes`                                    |

## PermissionKit

| Code                                        | Meaning                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| `PK_CONFIG_INVALID`                         | Invalid roles, patterns, policies or options                             |
| `PK_FORBIDDEN`                              | Thrown by `authorize()` (HTTP 403)                                       |
| `PK_UNAUTHENTICATED`                        | HTTP 401 body from integrations                                          |
| `PK_NO_RELATION_RESOLVER`                   | A condition used `relation()` without a resolver (decision fails closed) |
| `PK_STORE_QUERY_FAILED`, `PK_STORE_CORRUPT` | SQL role store failures                                                  |

## QueueLens

| Code                                     | Meaning                                   | HTTP |
| ---------------------------------------- | ----------------------------------------- | ---- |
| `QL_CONFIG_INVALID`, `QL_CONFIG_EXISTS`  | Configuration problems                    |      |
| `QL_REDIS_URL_MISSING`                   | No Redis URL for an app                   |      |
| `QL_REDIS_UNAVAILABLE`                   | Could not connect at startup              |      |
| `QL_BACKEND_UNAVAILABLE`                 | Redis error during a request              | 503  |
| `QL_APP_NOT_FOUND`, `QL_QUEUE_NOT_FOUND` | Unknown app or queue                      | 404  |
| `QL_UNSUPPORTED`                         | Action not supported by the adapter       | 501  |
| `QL_DRIVER_MISSING`                      | `bullmq` / `ioredis` / `pg` not installed |      |
| `QL_METRICS_DB_MISSING`                  | Metrics database variable not set         |      |
| `QL_TOKEN_MISSING`                       | Remote CLI command without a token        |      |

## Project Doctor

| Code                                                           | Meaning                                          |
| -------------------------------------------------------------- | ------------------------------------------------ |
| `PD_CONFIG_INVALID`, `PD_CONFIG_NOT_FOUND`, `PD_CONFIG_EXISTS` | Configuration problems                           |
| `PD_PATH_NOT_FOUND`                                            | Project directory does not exist                 |
| `PD_PLUGIN_LOAD_FAILED`, `PD_PLUGIN_INVALID`                   | Plugin problems                                  |
| `PD_FIX_CONFLICT`                                              | A fix would overwrite an existing file (refused) |
| `PD_FIX_PATH`                                                  | A fix pointed outside the project (refused)      |
