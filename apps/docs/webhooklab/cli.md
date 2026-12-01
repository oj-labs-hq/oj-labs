# WebhookLab CLI

Global options: `-c, --config <file>`, `--no-color`, `-v, --version`, `-h, --help`.

## `listen`

| Option                    | Default          | Description                                                                                |
| ------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `-p, --port <port>`       | `8787`           | Capture port (`0` = random)                                                                |
| `--host <host>`           | `127.0.0.1`      | Capture bind address                                                                       |
| `--path <path>`           | `/webhooks`      | Endpoint path prefix                                                                       |
| `-f, --forward <url>`     | —                | Forward each request and relay the response. Sub-paths and query strings are preserved.    |
| `--status <code>`         | `200`            | Mock response status                                                                       |
| `--delay <ms>`            | `0`              | Latency before responding                                                                  |
| `--fail-rate <0-1>`       | —                | Respond 500 to this fraction of requests                                                   |
| `--verify <provider>`     | —                | Verify signatures (`stripe`, `github`, `paystack`, `shopify`, `slack`, `standard`, `hmac`) |
| `--secret-env <name>`     | `WEBHOOK_SECRET` | Environment variable with the signing secret                                               |
| `--no-dashboard`          |                  | Do not start the dashboard                                                                 |
| `--dashboard-port <port>` | `8788`           | Dashboard port                                                                             |
| `--no-persist`            |                  | Keep requests in memory only                                                               |
| `--json`                  |                  | Print each request as a JSON fixture line                                                  |

Flags override the first endpoint in the config file.

## `requests`

List stored requests, newest first: `-n/--limit`, `-m/--method`, `-s/--status` (`500` or `5xx`), `-e/--endpoint`, `--search`, `--replays`, `--json`.

## `inspect <id>`

Headers, signature result, formatted body and the recorded response. Ids can be shortened to any unique suffix. `--raw` prints only the body bytes; `--json` the full record.

## `replay <id>`

`--to <url>` (default: the endpoint's `forward` URL), `--resign`. Exit code 1 if the target responds with 4xx/5xx or is unreachable.

## `export <id>`

`-f json|curl|http`, `--target <url>` (URL used in curl/http output), `-o <file>`.

## `diff <a> <b>`

Method, path and header differences (ignoring `date`, `user-agent`, `x-request-id`, `content-length`) and a structural JSON diff of the bodies.

## `sign <provider>`

Generate the headers a provider would send: `-d '<payload>'` or `--file body.json`, `--secret-env <name>`, `--send <url>` to POST the signed payload. The secret is read from the environment so it never appears in shell history.

## `dashboard`

Serve the dashboard for the stored requests without capturing; it picks up requests written by a `listen` process in the same directory.

## `init`, `clear --yes`

`init [--forward url] [--provider name] [--force]` writes `webhooklab.config.json`. `clear --yes` deletes all stored requests (permanent).
