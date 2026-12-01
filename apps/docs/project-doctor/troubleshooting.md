# Project Doctor troubleshooting

**A missing-dependency error (PD-DEP-006) for a path alias.**
Aliases declared in `tsconfig.json`/`jsconfig.json` `paths` are recognised automatically, as are `@/`, `~/`, `#`, `$lib/` and `virtual:` imports. For other bundler aliases, turn the rule off for that path with `ignore` or set `"rules": { "PD-DEP-006": "warning" }`.

**Monorepo packages are reported as missing dependencies.**
Files inside nested workspace packages (directories with their own `package.json`) are excluded from the root package's import check. Run Project Doctor inside each package to check them individually.

**PD-SEC-004 on a test fixture.**
The generic credential heuristic cannot know a value is fake. Add the fixture directory to `ignore`, or use obvious placeholders (`example`, `changeme`, `your_…`), which are skipped automatically.

**Secret found in a file I already deleted.**
Project Doctor scans the working tree, not history. If a real secret was ever committed, rotate it: removing the file does not remove it from git history.

**`--fix` did nothing in CI.**
Non-interactive runs only preview. Pass `--yes` to apply safe fixes.

**`--online` reports "Registry unreachable" (PD-NET-001).**
Check proxy settings (`HTTPS_PROXY`). The rest of the analysis still runs.
