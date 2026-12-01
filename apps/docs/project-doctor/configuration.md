# Project Doctor configuration

`.project-doctor.json` in the project root:

```json
{
  "ignore": ["legacy/**", "docs/generated/**"],
  "rules": { "PD-STR-002": "off", "PD-ENV-005": "error" },
  "disable": ["docker"],
  "plugins": ["./tools/doctor-checks.mjs"],
  "failOn": "error",
  "minScore": 80
}
```

| Key        | Description                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignore`   | Glob patterns excluded from scanning (in addition to `node_modules`, build output, caches and VCS directories)                                        |
| `rules`    | Override a rule's severity or turn it off by id                                                                                                       |
| `disable`  | Skip analyzers by id: `structure`, `node`, `environment`, `typescript`, `linting`, `git`, `docker`, `ci`, `security`, `build`, `deployment`, `online` |
| `plugins`  | JavaScript modules exporting analyzers ([Plugins](./plugins))                                                                                         |
| `failOn`   | Default for `--fail-on`                                                                                                                               |
| `minScore` | Default for `--min-score`                                                                                                                             |

Scans are bounded to 25,000 files. Text files over 1 MB (512 KB for secret scanning) and binary files are skipped.
