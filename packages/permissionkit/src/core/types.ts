/**
 * Public types for PermissionKit.
 *
 * Terminology:
 *  - action:      a dotted name such as `posts.update`. Requests always use concrete actions.
 *  - pattern:     what roles and policies grant: a concrete action or a trailing wildcard
 *                 (`posts.*`). See `patterns.ts` for exact matching rules.
 *  - subject:     who is asking (usually a user or service account).
 *  - resource:    what they are acting on (optional for non-resource actions).
 */

export interface RoleAssignment {
  role: string;
  /** Only applies when the request is in this tenant. */
  tenantId?: string;
  /** Only applies to resources of this type (and optionally this id). */
  resourceType?: string;
  resourceId?: string;
}

export interface Subject {
  id: string;
  roles?: ReadonlyArray<string | RoleAssignment>;
  /** Directly granted permission patterns, in addition to roles. */
  permissions?: readonly string[];
  /** Explicitly denied permission patterns. Deny always overrides allow. */
  deny?: readonly string[];
  /** Tenant the subject is currently acting in. Required when the engine is multi-tenant. */
  tenantId?: string;
  attributes?: Record<string, unknown>;
}

export interface Resource {
  type?: string;
  id?: string;
  tenantId?: string;
  [key: string]: unknown;
}

export interface AuthorizationRequest<A extends string = string> {
  subject: Subject;
  action: A;
  resource?: Resource;
  /** Request-scoped facts: IP, time, MFA status, feature flags... available to conditions. */
  context?: Record<string, unknown>;
}

export interface ConditionContext {
  subject: Subject;
  action: string;
  resource?: Resource;
  context: Record<string, unknown>;
  /** Relationship lookup for ReBAC-style rules. Throws if no resolver is configured. */
  relation(relation: string): Promise<boolean>;
}

export type Condition = (ctx: ConditionContext) => boolean | Promise<boolean>;

export interface ConditionalPermission {
  action: string;
  /** The grant only applies when the condition returns true. */
  when: Condition;
  description?: string;
}

export type PermissionEntry = string | ConditionalPermission;

export interface RoleDefinition {
  permissions?: readonly PermissionEntry[];
  deny?: readonly string[];
  /** Roles whose permissions (and denies) this role inherits. */
  inherits?: readonly string[];
  description?: string;
}

export type RolesConfig = Record<string, RoleDefinition | readonly PermissionEntry[]>;

export interface PolicyDefinition {
  name: string;
  /** One pattern or a list of patterns this policy applies to. */
  action: string | readonly string[];
  /** `allow` grants when the condition holds; `deny` blocks when it holds. Defaults to `allow`. */
  effect?: "allow" | "deny";
  condition: Condition;
  description?: string;
}

export type DecisionReason =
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

export interface Decision {
  allowed: boolean;
  reason: DecisionReason;
  action: string;
  subjectId: string;
  tenantId?: string;
  /** What produced the decision, for audit trails and debugging. */
  matched?: {
    role?: string;
    pattern?: string;
    policy?: string;
  };
  policyVersion: string;
  cached: boolean;
  /** Present for `condition_error` and `invalid_request`. Never contains subject data. */
  error?: string;
  evaluatedAt: string;
  durationMs: number;
}

export interface CacheOptions {
  /** Maximum number of decisions retained. Oldest are evicted first. */
  maxEntries?: number;
  /** Milliseconds a decision stays valid. */
  ttlMs?: number;
}

export type AuditHook = (decision: Decision, request: AuthorizationRequest) => void | Promise<void>;

export type RelationResolver = (args: {
  subject: Subject;
  relation: string;
  resource?: Resource;
}) => boolean | Promise<boolean>;

export interface EngineOptions<A extends string = string> {
  roles?: RolesConfig;
  policies?: readonly PolicyDefinition[];
  /**
   * The closed set of actions your application uses. When provided, requests for unknown
   * actions are rejected (catching typos like `post.update`) and the `can` signature is typed.
   */
  actions?: readonly A[];
  /** Human-readable policy version, included in every decision. Defaults to "1". */
  version?: string;
  /**
   * Require every request to carry a tenant and block access to resources in other tenants.
   * Defaults to false.
   */
  multiTenant?: boolean;
  /**
   * Allow the global `*` pattern (matches every action). Off by default because a single
   * mis-assigned role would grant everything. Scoped wildcards like `posts.*` are always allowed.
   */
  allowGlobalWildcard?: boolean;
  cache?: CacheOptions | false;
  onDecision?: AuditHook;
  /** Called when an audit hook throws. Audit failures never change a decision. */
  onAuditError?: (error: unknown) => void;
  relationResolver?: RelationResolver;
}

export interface RoleSnapshot {
  name: string;
  permissions: string[];
  conditionalPermissions: string[];
  deny: string[];
  inherits: string[];
  description?: string;
}

export interface PolicySnapshot {
  version: string;
  revision: number;
  roles: RoleSnapshot[];
  policies: Array<{
    name: string;
    action: string[];
    effect: "allow" | "deny";
    description?: string;
  }>;
}
