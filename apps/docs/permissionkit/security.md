# PermissionKit security model

These properties are covered by the security test suite (`packages/permissionkit/test/security.test.ts`).

- **Deny by default.** Only an explicit grant allows. Unknown roles, unknown actions (with `actions`), malformed subjects and invalid requests are denied.
- **Deny overrides allow.** Subject denies, role denies and deny policies are checked before any grant.
- **Fail closed.** A throwing deny policy denies. A throwing allow condition grants nothing. Conditions must return the literal `true`.
- **No accidental super-users.** The global `*` pattern needs `allowGlobalWildcard: true`; scoped wildcards cannot match sibling prefixes; direct subject permissions cannot use `*` unless enabled; requests containing wildcards are invalid.
- **No privilege escalation through configuration.** Inheritance cycles and unknown parents are rejected, and failed role updates are atomic.
- **Tenant isolation.** With `multiTenant: true`, a request needs a tenant, the resource must declare one, and they must match, even for admins. Tenant-scoped role assignments apply only in their tenant.
- **Safe caching.** Condition-dependent decisions are never cached; keys cover the whole security context; every configuration change clears the cache.
- **No information leaks in HTTP responses.** Integrations return generic 401/403 bodies without the decision reason.

## What PermissionKit does not do

- **Authentication.** It trusts the subject you pass. Build it from a verified session or token, never from client-supplied fields.
- **Frontend enforcement.** `permissionsFor()` is for showing or hiding UI. Always enforce on the server.
- **Data filtering in queries.** `filter()` works on loaded objects. For large datasets, add equivalent conditions to your database queries.
