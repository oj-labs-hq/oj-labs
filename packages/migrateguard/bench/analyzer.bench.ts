import { bench, describe } from "vitest";
import { analyzeMigrations } from "../src/core/analyzer.js";
import type { MigrationFile } from "../src/core/types.js";

// 500 migrations, ~5,000 statements: roughly the history of a large, long-lived application.
const migrations: MigrationFile[] = Array.from({ length: 500 }, (_, i) => {
  const v = String(i).padStart(5, "0");
  return {
    path: `migrations/${v}_m.sql`,
    absolutePath: `${v}.sql`,
    name: `${v}_m.sql`,
    version: v,
    isDown: false,
    content: `
      CREATE TABLE t${i} (id bigserial PRIMARY KEY, parent_id bigint REFERENCES t${Math.max(0, i - 1)}(id), name text NOT NULL);
      CREATE INDEX t${i}_parent_idx ON t${i} (parent_id);
      ALTER TABLE t${Math.max(0, i - 1)} ADD COLUMN c${i} text;
      UPDATE t${Math.max(0, i - 1)} SET c${i} = 'x' WHERE id < 100;
      INSERT INTO t${i} (name) VALUES ('a; b'), ('c');
      COMMENT ON TABLE t${i} IS 'generated';
      ALTER TABLE t${i} ALTER COLUMN name SET DEFAULT 'n';
      CREATE UNIQUE INDEX CONCURRENTLY t${i}_name_idx ON t${i} (name);
      ALTER TABLE t${i} RENAME COLUMN name TO title;
      DROP INDEX IF EXISTS old_${i};
    `,
  };
});

describe("MigrateGuard analysis throughput", () => {
  bench(
    "analyse 500 migrations (~5k statements)",
    async () => {
      await analyzeMigrations({ dialect: "postgres", migrations });
    },
    { iterations: 5 },
  );
});
