import type { Analyzer, Diagnostic } from "../core/types.js";

const EDITORCONFIG = `root = true

[*]
charset = utf-8
end_of_line = lf
indent_style = space
indent_size = 2
insert_final_newline = true
trim_trailing_whitespace = true

[*.md]
trim_trailing_whitespace = false
`;

export const structureAnalyzer: Analyzer = {
  id: "structure",
  name: "Project structure",
  categories: ["structure"],
  appliesTo: () => true,
  run(ctx) {
    const out: Diagnostic[] = [];
    const top = ctx
      .files()
      .filter((f) => !f.path.includes("/"))
      .map((f) => f.path.toLowerCase());
    if (!top.some((f) => f.startsWith("readme"))) {
      out.push({
        id: "PD-STR-001",
        category: "structure",
        severity: "warning",
        title: "No README",
        message: "The project has no README file.",
        remediation:
          "Add a README.md describing what the project does, how to run it and how to deploy it.",
      });
    }
    if (
      !top.some((f) => f.startsWith("license") || f.startsWith("licence")) &&
      ctx.packageJson?.private !== true
    ) {
      out.push({
        id: "PD-STR-002",
        category: "structure",
        severity: "info",
        title: "No LICENSE file",
        message: "Without a license, others have no legal right to use the code.",
        remediation:
          "Add a LICENSE file (choosealicense.com), or mark the package private if it is not meant to be shared.",
      });
    }
    if (!ctx.exists(".editorconfig")) {
      out.push({
        id: "PD-STR-003",
        category: "structure",
        severity: "info",
        title: "No .editorconfig",
        message: "Editors may disagree on indentation and line endings, creating noisy diffs.",
        remediation: "Add an .editorconfig file.",
        fix: {
          description: "Create .editorconfig with common defaults",
          safe: true,
          changes: [{ path: ".editorconfig", kind: "create", content: EDITORCONFIG }],
        },
      });
    }
    return out;
  },
};
