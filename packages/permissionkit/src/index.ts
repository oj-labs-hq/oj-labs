export { createPermissionEngine, type PermissionEngine } from "./core/engine.js";
export { PermissionKitError, ForbiddenError, ConfigurationError } from "./core/errors.js";
export { isValidAction } from "./core/patterns.js";
export {
  isOwner,
  sameTenant,
  hasAttribute,
  contextEquals,
  hasRelation,
  all,
  any,
  not,
} from "./core/conditions.js";
export type {
  AuditHook,
  AuthorizationRequest,
  CacheOptions,
  Condition,
  ConditionContext,
  ConditionalPermission,
  Decision,
  DecisionReason,
  EngineOptions,
  PermissionEntry,
  PolicyDefinition,
  PolicySnapshot,
  RelationResolver,
  Resource,
  RoleAssignment,
  RoleDefinition,
  RoleSnapshot,
  RolesConfig,
  Subject,
} from "./core/types.js";
export { MemoryRoleStore } from "./adapters/memory.js";
export {
  SqlRoleStore,
  pgExecutor,
  mysqlExecutor,
  sqliteExecutor,
  type SqlDialect,
  type SqlExecutor,
  type SqlRoleStoreOptions,
} from "./adapters/sql.js";
export {
  loadRoles,
  withStoredAssignments,
  type RoleStore,
  type StoredRole,
} from "./adapters/store.js";
