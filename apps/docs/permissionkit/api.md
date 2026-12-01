# PermissionKit API reference

## `createPermissionEngine(options)`

| Option                | Type                                           | Default            | Description                                              |
| --------------------- | ---------------------------------------------- | ------------------ | -------------------------------------------------------- |
| `roles`               | `RolesConfig`                                  | `{}`               | Role definitions                                         |
| `policies`            | `PolicyDefinition[]`                           | `[]`               | Initial policies                                         |
| `actions`             | `readonly string[]`                            | —                  | Closed set of actions; enables typing and typo detection |
| `version`             | `string`                                       | `"1"`              | Stamped on every decision                                |
| `multiTenant`         | `boolean`                                      | `false`            | Require tenants and block cross-tenant access            |
| `allowGlobalWildcard` | `boolean`                                      | `false`            | Permit the `*` pattern in grants                         |
| `cache`               | `{ maxEntries?, ttlMs? } \| false`             | `{ 10000, 60000 }` | Decision cache                                           |
| `onDecision`          | `(decision, request) => void \| Promise<void>` | —                  | Audit hook                                               |
| `onAuditError`        | `(error) => void`                              | —                  | Called when the audit hook throws                        |
| `relationResolver`    | `(args) => boolean \| Promise<boolean>`        | —                  | Backs `hasRelation()`                                    |

Throws `ConfigurationError` (`code: "PK_CONFIG_INVALID"`) for invalid patterns, role names, cycles, unknown parents, unknown actions and duplicate policy names.

## Engine methods

| Method                               | Returns             | Description                                              |
| ------------------------------------ | ------------------- | -------------------------------------------------------- |
| `can(request)`                       | `Promise<boolean>`  | `true` only when explicitly allowed                      |
| `check(request)`                     | `Promise<Decision>` | Full decision                                            |
| `authorize(request)`                 | `Promise<Decision>` | Throws `ForbiddenError` when denied                      |
| `filter(request, resources)`         | `Promise<R[]>`      | Resources the subject may act on, in order               |
| `definePolicy(policy)`               | `void`              | Add a policy (names must be unique)                      |
| `removePolicy(name)`                 | `boolean`           | Remove a policy                                          |
| `setRole(name, definition)`          | `void`              | Add or replace a role (validated atomically)             |
| `removeRole(name)`                   | `boolean`           | Remove a role (fails if another role inherits it)        |
| `replaceRoles(config)`               | `void`              | Replace every role atomically                            |
| `invalidate(subjectId?)`             | `number`            | Drop cached decisions                                    |
| `permissionsFor(subject, resource?)` | `string[]`          | Unconditional grants minus denies, **for UI hints only** |
| `snapshot()`                         | `PolicySnapshot`    | Serializable roles and policies                          |
| `version`, `revision`                |                     | Policy version string and change counter                 |

## `Decision`

```ts
interface Decision {
  allowed: boolean;
  reason:
    | "role"
    | "direct"
    | "policy"
    | "explicit_deny"
    | "policy_deny"
    | "no_match"
    | "tenant_mismatch"
    | "missing_tenant"
    | "invalid_request"
    | "condition_error";
  action: string;
  subjectId: string;
  tenantId?: string;
  matched?: { role?: string; pattern?: string; policy?: string };
  policyVersion: string;
  cached: boolean;
  error?: string; // for condition_error / invalid_request
  evaluatedAt: string;
  durationMs: number;
}
```

## Errors

| Class                | `code`                                      | When                                                                         |
| -------------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| `ConfigurationError` | `PK_CONFIG_INVALID`                         | Invalid roles, policies or options                                           |
| `ForbiddenError`     | `PK_FORBIDDEN`                              | `authorize()` denied; has `status: 403`, `reason`, `action`                  |
| `PermissionKitError` | `PK_NO_RELATION_RESOLVER`                   | A condition used `relation()` without a resolver (the decision fails closed) |
| `PermissionKitError` | `PK_STORE_QUERY_FAILED`, `PK_STORE_CORRUPT` | SQL role store failures (messages never include connection details)          |

## Conditions

`isOwner(field = "ownerId")`, `sameTenant()`, `hasAttribute(name, value)`, `contextEquals(key, value)`, `hasRelation(relation)`, `all(...)`, `any(...)`, `not(c)`.
