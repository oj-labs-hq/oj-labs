# Project Doctor CLI

Global options: `--no-color`, `-q, --quiet` (score line only), `--verbose` (include informational suggestions and skipped categories), `-v, --version`, `-h, --help`.

## `check [path]` and `analyze <path>`

| Option                                      | Description                                                       |
| ------------------------------------------- | ----------------------------------------------------------------- |
| `-f, --format pretty\|json\|markdown\|html` | Output format                                                     |
| `-o, --output <file>`                       | Write the report to a file                                        |
| `--fix`                                     | Preview safe fixes and apply after confirmation                   |
| `-y, --yes`                                 | Apply safe fixes without prompting                                |
| `--unsafe`                                  | Also offer behaviour-changing fixes (always confirmed separately) |
| `--online`                                  | Query the npm registry for outdated majors and advisories         |
| `--ci`                                      | Non-interactive                                                   |
| `--fail-on error\|warning\|info`            | Severity that causes exit 1 (default `error`)                     |
| `--min-score <0-100>`                       | Exit 1 when the score is lower                                    |
| `-c, --config <file>`                       | Config file (default `.project-doctor.json`)                      |

## `report [path]`

Writes `project-doctor-report.html` (or `-f markdown|json`, `-o <file>`) and prints the score. Never fails the build.

## `doctor [path]`

Checks the local machine against the project: the Node.js version against `engines.node`, the package manager named in `packageManager` (installed, major version), git, and Docker, Python or Go when the project uses them. Exit 1 if anything is missing or mismatched.

## `init`

Creates `.project-doctor.json`.

## JSON output

`--format json` produces the report with `tool: "project-doctor"`, `schemaVersion: 1`, `detection`, `score`, `grade`, `categories`, `diagnostics` (each with `id`, `category`, `severity`, `title`, `message`, `file`, `line`, `remediation`, `fixable: "safe" | "unsafe" | null`), `summary` and `stats`.
