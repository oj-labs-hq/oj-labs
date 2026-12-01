# Project Doctor plugins

A plugin is a JavaScript module exporting one analyzer or an array of them:

```js
// tools/doctor-checks.mjs
export default {
  id: "acme-readme-sections",
  name: "ACME README conventions",
  categories: ["structure"],
  appliesTo: (ctx) => ctx.exists("README.md"),
  run(ctx) {
    const readme = ctx.readText("README.md") ?? "";
    return /^## Runbook/m.test(readme)
      ? []
      : [
          {
            id: "ACME-001",
            category: "structure",
            severity: "warning",
            title: "README has no Runbook section",
            message: "On-call engineers rely on a Runbook section.",
            file: "README.md",
            remediation: "Add a '## Runbook' section with alerts, dashboards and escalation.",
          },
        ];
  },
};
```

Register it with `"plugins": ["./tools/doctor-checks.mjs"]`.

## The context

| Member                                                                | Description                                                                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ctx.root`                                                            | Absolute project path                                                             |
| `ctx.files()`                                                         | Indexed files `{ path, size }` (forward-slash relative paths), bounded and cached |
| `ctx.exists(path)`, `ctx.readText(path)`, `ctx.readJson(path)`        | Cached reads; `readJson` accepts JSONC                                            |
| `ctx.packageJson`, `ctx.allDependencies()`, `ctx.hasDependency(name)` | Node.js manifest helpers                                                          |
| `ctx.trackedFiles()`, `ctx.isGitIgnored(path)`                        | git helpers (`null`/`undefined` outside a repository)                             |
| `ctx.detection`                                                       | Detected languages, frameworks, package manager, databases and tools              |
| `ctx.online`, `ctx.fetch`                                             | Whether `--online` was passed, and the fetch implementation to use                |

A diagnostic may include a `fix`: `{ description, safe, changes: [{ path, kind: "create" | "append" | "modify", content }] }`. Only mark a fix `safe` when it cannot change behaviour.

An analyzer that throws is reported as `PD-INTERNAL` and does not stop the other analyzers.
