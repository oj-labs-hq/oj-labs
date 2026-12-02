<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark-on-dark.svg" />
    <img src="https://raw.githubusercontent.com/oj-labs-hq/oj-labs/main/docs/assets/brand/oj-labs-mark.svg" width="56" alt="OJ Labs" />
  </picture>
</p>

# Project Doctor

**Diagnose a project's health before you ship it.** Project Doctor detects your stack (Node.js, TypeScript, React, Next.js, Vue, Nuxt, Angular, NestJS, Express, Fastify, Python, Django, FastAPI, PHP, Laravel, Go, Docker, PostgreSQL, MySQL…) and checks dependencies, environment variables, secrets, TypeScript, linting, git, Docker, CI/CD, build and deployment configuration.

```
Project Doctor

Project:         my-application
Framework:       Next.js, React
Languages:       JavaScript, TypeScript, Node.js
Package Manager: pnpm

Health Summary

  Structure      PASS
  Dependencies   PASS
  Environment    WARNING   2 warnings
  TypeScript     PASS
  Security       WARNING   1 warning
  Git            PASS
  CI/CD          PASS

Overall Health: 91/100 (grade A)
Issues requiring attention: 3
```

## Commands

| Command                            | What it does                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `check [path]` / `analyze <path>`  | Run all applicable analyzers                                                                     |
| `check --fix`                      | Preview safe fixes, then apply after confirmation (backups in `.project-doctor/backups/`)        |
| `check --fix --yes`                | Apply safe fixes non-interactively                                                               |
| `check --unsafe --fix`             | Also offer fixes that change behaviour (always prompted separately)                              |
| `check --online`                   | Also check the npm registry for outdated majors and known advisories                             |
| `report [-f html\|markdown\|json]` | Write a report file without failing                                                              |
| `doctor`                           | Check your local toolchain (Node vs `engines`, package manager vs `packageManager`, git, Docker) |
| `init`                             | Create `.project-doctor.json`                                                                    |

Common flags: `--format pretty|json|markdown|html`, `--fail-on error|warning|info`, `--min-score <n>`, `--ci`, `--verbose`.

## Guarantees

- **Never prints secret values.** Secrets are shown as a type plus a 4-character prefix; `.env` comparisons report variable names only.
- **Never rewrites files silently.** Fixes are previewed as diffs, modified files are backed up, `create` never overwrites, and nothing is written outside the project.
- **Offline by default.** `--online` sends only package names and version ranges to the public npm registry.
- **Deterministic score**: `100 − (10 × errors + 3 × warnings)`, each rule counted at most three times. Grades: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60.

## Extending

Load extra analyzers with `"plugins": ["./tools/doctor-checks.mjs"]` in `.project-doctor.json`. A plugin exports objects with `id`, `categories`, `appliesTo(ctx)` and `run(ctx)`.

Full documentation: [`apps/docs/project-doctor`](../../apps/docs/project-doctor/index.md). License: MIT.
