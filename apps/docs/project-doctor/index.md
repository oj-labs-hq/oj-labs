# Project Doctor

Project Doctor inspects a project and tells you what will hurt before it does: undeclared dependencies, drifting lockfiles, environment variables missing in production, committed secrets, loose TypeScript, unpinned base images, CI that never runs tests, and more. Every finding has a stable id, a location and a concrete fix, and the health score is computed by a documented formula.

<img class="product-shot" src="/screenshots/project-doctor-terminal.png" alt="Project Doctor terminal output with a health summary and score" />

## Quick start

```bash
npx @oj-labs/project-doctor check
npx @oj-labs/project-doctor check --fix        # preview safe fixes, confirm, apply
npx @oj-labs/project-doctor report             # writes project-doctor-report.html
npx @oj-labs/project-doctor doctor             # is my machine set up for this project?
```

## Detection

Project Doctor detects languages, frameworks, the package manager, databases and tools from manifests and files: `package.json` dependencies (Next.js, Nuxt, Angular, NestJS, Remix, Astro, SvelteKit, Vue, React, Svelte, Fastify, Express, Koa, Hono), `requirements.txt`/`pyproject.toml`/`Pipfile` (Django, FastAPI, Flask), `composer.json` (Laravel, Symfony), `go.mod` (Gin, Echo), Dockerfiles, Compose files (PostgreSQL, MySQL, Redis images) and CI configuration. Analyzers that do not apply to the project are skipped and their categories shown as "—".

## Safe fixes

`--fix` collects fixes, merges ones that touch the same file, and shows them as a diff:

```
1. Update .env.example (3 fixes) [safe] PD-ENV-003, PD-ENV-005, PD-ENV-005
   modify .env.example
     DATABASE_URL=
   + STRIPE_KEY=
   + SENTRY_DSN=
```

- Interactive terminals are asked for confirmation; non-interactive runs only preview, unless you pass `--yes`.
- Existing files are copied to `.project-doctor/backups/<timestamp>/` before being changed.
- `create` changes never overwrite an existing file, and nothing is written outside the project.
- Fixes that change behaviour (for example enabling TypeScript `strict`) are only offered with `--unsafe` and need a separate confirmation, even with `--yes`.
- Secret values are never copied: a generated `.env.example` contains variable names with empty values.

## Exit codes

`0` healthy · `1` findings at or above `--fail-on` (default `error`) or score below `--min-score` · `2` usage or config error · `3` unexpected error.

Next: [CLI reference](./cli) · [Checks & scoring](./checks) · [Configuration](./configuration) · [Plugins](./plugins)
