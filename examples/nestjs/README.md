# NestJS example

Controllers declare permissions with `@RequirePermission(...)`; a global guard created by `createPermissionGuard` enforces them. The integration has no runtime dependency on `@nestjs/*` internals beyond the guard contract.

```bash
pnpm --filter @oj-labs/example-nestjs start
curl -H 'x-user: linus' http://localhost:3002/projects
pnpm --filter @oj-labs/example-nestjs test
```

Nest returns `403 Forbidden` when the guard denies a request, including anonymous requests. Throw your own `UnauthorizedException` from `subject` if you prefer 401 for missing credentials.
