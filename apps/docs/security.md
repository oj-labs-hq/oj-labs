# Security

## Reporting vulnerabilities

Report privately via the repository's **Security → Report a vulnerability** page. Do not open public issues for security problems. See [SECURITY.md](https://github.com/oj-labs-hq/oj-labs/blob/main/SECURITY.md).

## Security properties by product

| Product        | Key properties                                                                                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MigrateGuard   | Never executes migrations; read-only database sessions; URLs only from environment variables; passwords redacted from all output                                                                                                                |
| WebhookLab     | Local-first, no external services; dashboard on a separate loopback port with token, HttpOnly SameSite=Strict cookie, Host and Origin checks and anti-CSRF header; constant-time signature checks with replay tolerance; configurable retention |
| PermissionKit  | Deny by default, deny overrides allow, fail closed on errors, no unsafe wildcards, tenant isolation, context-aware caching ([details](/permissionkit/security))                                                                                 |
| QueueLens      | Payload values hidden by default; viewer/admin tokens; CSRF protection on actions; actions only reported as successful when the backend confirms; loopback bind by default                                                                      |
| Project Doctor | Offline by default; secret values never printed; fixes previewed, backed up, never outside the project                                                                                                                                          |

## Shared practices

- Structured logging redacts keys such as `password`, `token`, `secret`, `authorization`, `cookie` and credentials embedded in URLs, at the logger level so no call site can forget it.
- Error messages never include connection strings or secret values.
- Configuration files reference secrets by environment variable **name**.
- The repository runs dependency review, `pnpm audit`, CodeQL and gitleaks on every pull request.
