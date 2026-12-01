// Example custom rule: every CREATE TABLE must be followed by a COMMENT ON TABLE in the same file.
export default {
  id: "ACME001",
  name: "require-table-comment",
  title: "New tables must be documented",
  severity: "warning",
  confidence: "confirmed",
  explanation: "Our data catalogue is generated from table comments.",
  impact: "The table will be missing from the data catalogue.",
  remediation: "Add COMMENT ON TABLE <name> IS '...';",
  check(ctx) {
    const commented = new Set(
      ctx.migration.statements
        .filter((s) => s.ast.kind === "unknown" && /^COMMENT\s+ON\s+TABLE/i.test(s.text))
        .map((s) => /^COMMENT\s+ON\s+TABLE\s+("?)([\w.]+)\1/i.exec(s.text)?.[2]?.toLowerCase()),
    );
    for (const s of ctx.migration.statements) {
      if (s.ast.kind === "create_table" && !commented.has(s.ast.table)) {
        ctx.report(s, { message: `Table "${s.ast.table}" has no COMMENT ON TABLE.` });
      }
    }
  },
};
