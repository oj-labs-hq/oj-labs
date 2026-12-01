import type { SchemaModel } from "../core/schema.js";
import type { Dialect } from "../core/types.js";

export interface AppliedMigration {
  /** Identifier as stored by the migration tool (file name, version or migration name). */
  id: string;
  appliedAt?: string;
}

export interface MigrationHistory {
  table: string;
  tool: string;
  applied: AppliedMigration[];
}

/**
 * Read-only access to a live database. Implementations must never issue writes: every
 * built-in adapter switches its session to read-only mode before running any query.
 */
export interface DatabaseAdapter {
  readonly dialect: Dialect;
  serverVersion(): Promise<{ raw: string; major: number }>;
  inspectSchema(): Promise<SchemaModel>;
  /** Detects a known migration history table, or uses the configured one. */
  migrationHistory(table?: string): Promise<MigrationHistory | undefined>;
  close(): Promise<void>;
}

/** Known migration tools and how to read their history tables. */
export const HISTORY_TABLES: Array<{
  table: string;
  tool: string;
  column: string;
  filter?: string;
}> = [
  {
    table: "_prisma_migrations",
    tool: "Prisma",
    column: "migration_name",
    filter: "finished_at IS NOT NULL AND rolled_back_at IS NULL",
  },
  { table: "knex_migrations", tool: "Knex", column: "name" },
  { table: "flyway_schema_history", tool: "Flyway", column: "script", filter: "success = true" },
  { table: "schema_migrations", tool: "golang-migrate / Rails / dbmate", column: "version" },
  { table: "SequelizeMeta", tool: "Sequelize", column: "name" },
  { table: "migrations", tool: "TypeORM / Laravel", column: "name" },
  { table: "goose_db_version", tool: "goose", column: "version_id", filter: "is_applied = true" },
  { table: "kysely_migration", tool: "Kysely", column: "name" },
];
