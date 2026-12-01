import type { RoleAssignment } from "../core/types.js";
import { sameAssignment, validateStoredRole, type RoleStore, type StoredRole } from "./store.js";

/** In-process store. Useful for tests, prototypes and single-instance apps with static roles. */
export class MemoryRoleStore implements RoleStore {
  private readonly roles = new Map<string, StoredRole>();
  private readonly assignments = new Map<string, RoleAssignment[]>();

  constructor(seed: { roles?: StoredRole[]; assignments?: Record<string, RoleAssignment[]> } = {}) {
    for (const r of seed.roles ?? [])
      this.roles.set(r.name, structuredClone(validateStoredRole(r)));
    for (const [subject, list] of Object.entries(seed.assignments ?? {})) {
      this.assignments.set(
        subject,
        list.map((a) => ({ ...a })),
      );
    }
  }

  async listRoles(): Promise<StoredRole[]> {
    return [...this.roles.values()]
      .map((r) => structuredClone(r))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveRole(role: StoredRole): Promise<void> {
    this.roles.set(role.name, structuredClone(validateStoredRole(role)));
  }

  async deleteRole(name: string): Promise<void> {
    this.roles.delete(name);
  }

  async getAssignments(subjectId: string, tenantId?: string): Promise<RoleAssignment[]> {
    const list = this.assignments.get(subjectId) ?? [];
    return list
      .filter((a) => tenantId === undefined || a.tenantId === undefined || a.tenantId === tenantId)
      .map((a) => ({ ...a }));
  }

  async assign(subjectId: string, assignment: RoleAssignment): Promise<void> {
    const list = this.assignments.get(subjectId) ?? [];
    if (!list.some((a) => sameAssignment(a, assignment))) list.push({ ...assignment });
    this.assignments.set(subjectId, list);
  }

  async unassign(subjectId: string, assignment: RoleAssignment): Promise<void> {
    const list = this.assignments.get(subjectId) ?? [];
    this.assignments.set(
      subjectId,
      list.filter((a) => !sameAssignment(a, assignment)),
    );
  }
}
