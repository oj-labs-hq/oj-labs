# Security Policy

OJ Labs tools handle sensitive material: authorization decisions (PermissionKit), database connections (MigrateGuard), webhook payloads and signing secrets (WebhookLab), job payloads (QueueLens) and project secrets (Project Doctor). Security reports are taken seriously.

## Reporting a vulnerability

**Do not open a public issue for security problems.**

Report privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. This creates a private advisory visible only to the maintainers.

Please include:

- the affected package and version,
- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- any suggested fix.

## What to expect

- Acknowledgement within 5 working days.
- An initial assessment and severity rating within 10 working days.
- A fix, a coordinated disclosure date and credit (if you want it) in the published advisory.

## Supported versions

All packages are pre-1.0. Security fixes are released for the latest minor version of each package.

| Package                   | Supported  |
| ------------------------- | ---------- |
| `@oj-labs/permissionkit`  | latest 0.x |
| `@oj-labs/migrateguard`   | latest 0.x |
| `@oj-labs/webhooklab`     | latest 0.x |
| `@oj-labs/queuelens`      | latest 0.x |
| `@oj-labs/project-doctor` | latest 0.x |

## Security design summary

- **PermissionKit** denies by default, rejects unsafe wildcards, fails closed when a condition throws, isolates tenants, and never caches decisions that depended on conditions.
- **MigrateGuard** never executes migrations. Database connections are read-only at the session level, and connection strings come from environment variables and are redacted from errors and logs.
- **WebhookLab** is local-first. The dashboard runs on a separate loopback-only port behind a per-run token stored in an HttpOnly, SameSite=Strict cookie, with Host-header (DNS rebinding) and anti-CSRF checks.
- **QueueLens** hides job payload values by default. Admin operations need an admin token, and success is reported only once the queue backend confirms it.
- **Project Doctor** works offline by default and never prints secret values.

Repository automation includes dependency review, `pnpm audit`, CodeQL and gitleaks secret scanning (`.github/workflows/security.yml`).
