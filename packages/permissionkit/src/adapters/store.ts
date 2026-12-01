import type { PermissionEngine } from "../core/engine.js";
import { ConfigurationError } from "../core/errors.js";
import type { RoleAssignment, Subject } from "../core/types.js";

/**
 * A role definition that can be persisted. Conditional permissions are code, not data, so
 * they live in your application (as policies or code-defined roles), never in the database.
 */
export interface StoredRole {
  name: string;
  permissions: string[];
  deny: string[];
  inherits: string[];
  description?: string;
}

/**
 * Persistence contract for roles and role assignments. Implement this to back PermissionKit
 * with any database; `MemoryRoleStore` and `SqlRoleStore` are provided.
 */
export interface RoleStore {
  listRoles(): Promise<StoredRole[]>;
  saveRole(role: StoredRole): Promise<void>;
  deleteRole(name: string): Promise<void>;
  /** Assignments for a subject. When `tenantId` is given, only global and that tenant's assignments. */
  getAssignments(subjectId: string, tenantId?: string): Promise<RoleAssignment[]>;
  assign(subjectId: string, assignment: RoleAssignment): Promise<void>;
  unassign(subjectId: string, assignment: RoleAssignment): Promise<void>;
}

export function validateStoredRole(role: StoredRole): StoredRole {
  const isStringArray = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string");
  if (!role || typeof role.name !== "string" || role.name.length === 0) {
    throw new ConfigurationError("Stored role requires a name.");
  }
  if (
    !isStringArray(role.permissions) ||
    !isStringArray(role.deny) ||
    !isStringArray(role.inherits)
  ) {
    throw new ConfigurationError(
      `Stored role "${role.name}" must have string arrays for permissions, deny and inherits.`,
    );
  }
  return role;
}

/**
 * Loads every stored role into the engine atomically. If any role is invalid (bad pattern,
 * unknown parent, cycle) the engine keeps its previous roles and the error is thrown.
 */
export async function loadRoles(
  engine: PermissionEngine<string>,
  store: RoleStore,
): Promise<number> {
  const stored = await store.listRoles();
  const config: Record<
    string,
    { permissions: string[]; deny: string[]; inherits: string[]; description?: string }
  > = {};
  for (const r of stored) {
    const role = validateStoredRole(r);
    config[role.name] = {
      permissions: role.permissions,
      deny: role.deny,
      inherits: role.inherits,
      ...(role.description ? { description: role.description } : {}),
    };
  }
  engine.replaceRoles(config);
  return stored.length;
}

/**
 * Returns a copy of the subject with stored assignments merged into `roles`. Use this in
 * request middleware so authorization always reflects the database, not a stale session.
 */
export async function withStoredAssignments<S extends Subject>(
  store: RoleStore,
  subject: S,
): Promise<S> {
  const assignments = await store.getAssignments(subject.id, subject.tenantId);
  return { ...subject, roles: [...(subject.roles ?? []), ...assignments] };
}

export const sameAssignment = (a: RoleAssignment, b: RoleAssignment): boolean =>
  a.role === b.role &&
  (a.tenantId ?? "") === (b.tenantId ?? "") &&
  (a.resourceType ?? "") === (b.resourceType ?? "") &&
  (a.resourceId ?? "") === (b.resourceId ?? "");
