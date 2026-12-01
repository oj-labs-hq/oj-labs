import { ConfigurationError, PermissionKitError } from "../core/errors.js";
import type { RoleAssignment } from "../core/types.js";
import { validateStoredRole, type RoleStore, type StoredRole } from "./store.js";

export type SqlDialect = "postgres" | "mysql" | "sqlite";

type Row = Record<string, unknown>;

/**
 * Minimal query interface so PermissionKit does not depend on a particular driver.
 * Use `pgExecutor`, `mysqlExecutor` or `sqliteExecutor`, or write a three-line adapter.
 */
export interface SqlExecutor {
  query(sql: string, params: readonly unknown[]): Promise<Row[]>;
}

export interface SqlRoleStoreOptions {
  dialect: SqlDialect;
  executor: SqlExecutor;
  /** Table name prefix. Must be a plain identifier; it is interpolated into SQL. */
  tablePrefix?: string;
}

/** Wraps `pg` Pool/Client or PGlite (anything whose `query` resolves to `{ rows }`). */
export function pgExecutor(client: {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}): SqlExecutor {
  return { query: async (sql, params) => (await client.query(sql, [...params])).rows as Row[] };
}

/** Wraps a `mysql2/promise` Pool or Connection. */
export function mysqlExecutor(pool: {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
}): SqlExecutor {
  return {
    query: async (sql, params) => {
      const [rows] = await pool.query(sql, [...params]);
      return Array.isArray(rows) ? (rows as Row[]) : [];
    },
  };
}

/** Wraps Node's built-in `node:sqlite` DatabaseSync (or better-sqlite3, which has the same shape). */
export function sqliteExecutor(db: {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}): SqlExecutor {
  return {
    query: async (sql, params) => {
      const stmt = db.prepare(sql);
      return /^\s*(select|with)\b/i.test(sql)
        ? (stmt.all(...params) as Row[])
        : (stmt.run(...params), []);
    },
  };
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;

/**
 * Stores roles and assignments in two tables. Nullable scope columns are stored as empty
 * strings so a single UNIQUE constraint works the same way on every dialect.
 */
export class SqlRoleStore implements RoleStore {
  private readonly dialect: SqlDialect;
  private readonly db: SqlExecutor;
  readonly rolesTable: string;
  readonly assignmentsTable: string;

  constructor(options: SqlRoleStoreOptions) {
    const prefix = options.tablePrefix ?? "permissionkit_";
    if (!IDENT.test(`${prefix}roles`)) {
      throw new ConfigurationError(
        `Invalid table prefix "${prefix}". Use letters, digits and underscores only.`,
      );
    }
    if (!["postgres", "mysql", "sqlite"].includes(options.dialect)) {
      throw new ConfigurationError(`Unsupported dialect "${String(options.dialect)}".`);
    }
    this.dialect = options.dialect;
    this.db = options.executor;
    this.rolesTable = `${prefix}roles`;
    this.assignmentsTable = `${prefix}assignments`;
  }

  /** DDL for the two tables. Run it through your migration tool, or call `migrate()` once. */
  schema(): string[] {
    const text = this.dialect === "mysql" ? "VARCHAR(191)" : "TEXT";
    const json = this.dialect === "mysql" ? "LONGTEXT" : "TEXT";
    const ts =
      this.dialect === "postgres"
        ? "TIMESTAMPTZ"
        : this.dialect === "mysql"
          ? "DATETIME(3)"
          : "TEXT";
    return [
      `CREATE TABLE IF NOT EXISTS ${this.rolesTable} (
  name ${text} PRIMARY KEY,
  permissions ${json} NOT NULL,
  deny ${json} NOT NULL,
  inherits ${json} NOT NULL,
  description ${json},
  updated_at ${ts} NOT NULL
)`,
      `CREATE TABLE IF NOT EXISTS ${this.assignmentsTable} (
  subject_id ${text} NOT NULL,
  role ${text} NOT NULL,
  tenant_id ${text} NOT NULL DEFAULT '',
  resource_type ${text} NOT NULL DEFAULT '',
  resource_id ${text} NOT NULL DEFAULT '',
  PRIMARY KEY (subject_id, role, tenant_id, resource_type, resource_id)
)`,
    ];
  }

  async migrate(): Promise<void> {
    for (const statement of this.schema()) await this.run(statement, []);
  }

  private p(i: number): string {
    return this.dialect === "postgres" ? `$${i}` : "?";
  }

  private async run(sql: string, params: unknown[]): Promise<Row[]> {
    try {
      return await this.db.query(sql, params);
    } catch (err) {
      // Driver errors can include connection strings; keep only the message class.
      throw new PermissionKitError(
        "PK_STORE_QUERY_FAILED",
        `Role store query failed: ${err instanceof Error ? err.message.split("\n")[0] : "unknown error"}`,
      );
    }
  }

  private parseList(value: unknown, field: string): string[] {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === "string")) {
      throw new PermissionKitError(
        "PK_STORE_CORRUPT",
        `Stored role field "${field}" is not a string array.`,
      );
    }
    return parsed;
  }

  async listRoles(): Promise<StoredRole[]> {
    const rows = await this.run(
      `SELECT name, permissions, deny, inherits, description FROM ${this.rolesTable} ORDER BY name`,
      [],
    );
    return rows.map((r) => ({
      name: String(r.name),
      permissions: this.parseList(r.permissions, "permissions"),
      deny: this.parseList(r.deny, "deny"),
      inherits: this.parseList(r.inherits, "inherits"),
      ...(r.description ? { description: String(r.description) } : {}),
    }));
  }

  async saveRole(role: StoredRole): Promise<void> {
    validateStoredRole(role);
    const values = [
      role.name,
      JSON.stringify(role.permissions),
      JSON.stringify(role.deny),
      JSON.stringify(role.inherits),
      role.description ?? null,
      this.dialect === "sqlite" ? new Date().toISOString() : new Date(),
    ];
    const cols = "name, permissions, deny, inherits, description, updated_at";
    const placeholders = values.map((_, i) => this.p(i + 1)).join(", ");
    const sql =
      this.dialect === "mysql"
        ? `INSERT INTO ${this.rolesTable} (${cols}) VALUES (${placeholders})
           ON DUPLICATE KEY UPDATE permissions = VALUES(permissions), deny = VALUES(deny),
           inherits = VALUES(inherits), description = VALUES(description), updated_at = VALUES(updated_at)`
        : `INSERT INTO ${this.rolesTable} (${cols}) VALUES (${placeholders})
           ON CONFLICT (name) DO UPDATE SET permissions = excluded.permissions, deny = excluded.deny,
           inherits = excluded.inherits, description = excluded.description, updated_at = excluded.updated_at`;
    await this.run(sql, values);
  }

  async deleteRole(name: string): Promise<void> {
    await this.run(`DELETE FROM ${this.assignmentsTable} WHERE role = ${this.p(1)}`, [name]);
    await this.run(`DELETE FROM ${this.rolesTable} WHERE name = ${this.p(1)}`, [name]);
  }

  async getAssignments(subjectId: string, tenantId?: string): Promise<RoleAssignment[]> {
    const rows =
      tenantId === undefined
        ? await this.run(
            `SELECT role, tenant_id, resource_type, resource_id FROM ${this.assignmentsTable} WHERE subject_id = ${this.p(1)} ORDER BY role, tenant_id, resource_type, resource_id`,
            [subjectId],
          )
        : await this.run(
            `SELECT role, tenant_id, resource_type, resource_id FROM ${this.assignmentsTable}
             WHERE subject_id = ${this.p(1)} AND (tenant_id = '' OR tenant_id = ${this.p(2)})
             ORDER BY role, tenant_id, resource_type, resource_id`,
            [subjectId, tenantId],
          );
    return rows.map((r) => {
      const a: RoleAssignment = { role: String(r.role) };
      if (r.tenant_id) a.tenantId = String(r.tenant_id);
      if (r.resource_type) a.resourceType = String(r.resource_type);
      if (r.resource_id) a.resourceId = String(r.resource_id);
      return a;
    });
  }

  async assign(subjectId: string, a: RoleAssignment): Promise<void> {
    const values = [subjectId, a.role, a.tenantId ?? "", a.resourceType ?? "", a.resourceId ?? ""];
    const placeholders = values.map((_, i) => this.p(i + 1)).join(", ");
    const cols = "subject_id, role, tenant_id, resource_type, resource_id";
    const sql =
      this.dialect === "mysql"
        ? `INSERT IGNORE INTO ${this.assignmentsTable} (${cols}) VALUES (${placeholders})`
        : `INSERT INTO ${this.assignmentsTable} (${cols}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
    await this.run(sql, values);
  }

  async unassign(subjectId: string, a: RoleAssignment): Promise<void> {
    await this.run(
      `DELETE FROM ${this.assignmentsTable} WHERE subject_id = ${this.p(1)} AND role = ${this.p(2)}
       AND tenant_id = ${this.p(3)} AND resource_type = ${this.p(4)} AND resource_id = ${this.p(5)}`,
      [subjectId, a.role, a.tenantId ?? "", a.resourceType ?? "", a.resourceId ?? ""],
    );
  }
}
