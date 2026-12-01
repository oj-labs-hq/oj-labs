import type { ProjectContext } from "../core/context.js";
import type { Analyzer, Diagnostic } from "../core/types.js";
import { NODE_BUILTINS, lineOf, packageNameOf, rootSourceFiles } from "./helpers.js";

const LOCKFILES: Record<string, string> = {
  "package-lock.json": "npm",
  "npm-shrinkwrap.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lockb": "bun",
  "bun.lock": "bun",
};

/** Import specifiers that are resolved by tooling rather than node_modules. */
function aliasPrefixes(ctx: ProjectContext): string[] {
  const prefixes = [
    "@/",
    "~/",
    "#",
    "virtual:",
    "astro:",
    "$app/",
    "$lib/",
    "$env/",
    "bun:",
    "cloudflare:",
    "~~/",
    "@@/",
  ];
  for (const cfg of ["tsconfig.json", "jsconfig.json"]) {
    const paths = ctx.readJson<{ compilerOptions?: { paths?: Record<string, unknown> } }>(cfg).value
      ?.compilerOptions?.paths;
    for (const key of Object.keys(paths ?? {})) prefixes.push(key.replace(/\*$/, ""));
  }
  return prefixes;
}

const IMPORT_RE =
  /(?:^|[^\w$.])(?:import\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?|export\s+(?:type\s+)?[\w*${}\s,]+?\s+from\s+|require\s*\(\s*|import\s*\(\s*)["']([^"'\n]+)["']/g;

function lockfileDeclares(
  ctx: ProjectContext,
  lockfile: string,
  name: string,
): boolean | undefined {
  const text = ctx.readText(lockfile, 50_000_000);
  if (text === undefined) return undefined;
  if (lockfile === "package-lock.json" || lockfile === "npm-shrinkwrap.json") {
    try {
      const lock = JSON.parse(text) as {
        packages?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
      };
      return Boolean(lock.packages?.[`node_modules/${name}`] ?? lock.dependencies?.[name]);
    } catch {
      return undefined;
    }
  }
  if (lockfile === "pnpm-lock.yaml") {
    // importers['.'] lists direct dependencies as "      name:" (v6+) or "  name: version" (v5).
    const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    return new RegExp(`^\\s+['"]?${escaped}['"]?:`, "m").test(text);
  }
  if (lockfile === "yarn.lock") {
    const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    return new RegExp(`^"?${escaped}@`, "m").test(text);
  }
  return undefined; // bun.lockb is binary
}

export const nodeAnalyzer: Analyzer = {
  id: "node",
  name: "Node.js dependencies and scripts",
  categories: ["dependencies", "scripts"],
  appliesTo: (ctx) => ctx.exists("package.json"),
  run(ctx) {
    const out: Diagnostic[] = [];
    if (ctx.packageJsonError) {
      out.push({
        id: "PD-DEP-009",
        category: "dependencies",
        severity: "error",
        title: "package.json is not valid JSON",
        message: `package.json could not be parsed: ${ctx.packageJsonError}`,
        file: "package.json",
        remediation:
          "Fix the JSON syntax error; every package manager and tool will fail until then.",
      });
      return out;
    }
    const pkg = ctx.packageJson!;
    const deps = pkg.dependencies ?? {};
    const dev = pkg.devDependencies ?? {};
    const isWorkspaceRoot = Boolean(pkg.workspaces) || ctx.exists("pnpm-workspace.yaml");

    // Lockfiles and package manager consistency
    const lockfiles = Object.keys(LOCKFILES).filter((l) => ctx.exists(l));
    const declaredDeps = Object.keys({ ...deps, ...dev }).length;
    if (lockfiles.length === 0 && declaredDeps > 0) {
      out.push({
        id: "PD-DEP-001",
        category: "dependencies",
        severity: "warning",
        title: "No lockfile",
        message:
          "Dependencies are declared but no lockfile is committed, so installs are not reproducible.",
        file: "package.json",
        remediation:
          "Run your package manager's install command and commit the generated lockfile.",
      });
    }
    const managers = new Set(lockfiles.map((l) => LOCKFILES[l]));
    if (managers.size > 1) {
      out.push({
        id: "PD-DEP-002",
        category: "dependencies",
        severity: "warning",
        title: "Multiple lockfiles",
        message: `Lockfiles for several package managers are present: ${lockfiles.join(", ")}.`,
        remediation:
          "Pick one package manager, delete the other lockfiles and set the `packageManager` field.",
      });
    }
    const declaredPm = pkg.packageManager?.split("@")[0];
    if (declaredPm && managers.size === 1 && !managers.has(declaredPm)) {
      out.push({
        id: "PD-DEP-003",
        category: "dependencies",
        severity: "warning",
        title: "packageManager does not match the lockfile",
        message: `package.json declares ${declaredPm} but the lockfile is for ${[...managers][0]}.`,
        file: "package.json",
        remediation: "Make the `packageManager` field and the committed lockfile agree.",
      });
    }

    // Declaration hygiene
    for (const name of Object.keys(deps)) {
      if (name in dev) {
        out.push({
          id: "PD-DEP-004",
          category: "dependencies",
          severity: "warning",
          title: "Dependency declared twice",
          message: `"${name}" is in both dependencies and devDependencies.`,
          file: "package.json",
          remediation:
            "Keep it in dependencies if it is needed at runtime, otherwise in devDependencies only.",
        });
      }
    }
    for (const [name, range] of Object.entries({ ...deps, ...dev })) {
      if (
        range === "*" ||
        range === "latest" ||
        range === "" ||
        /^(git|github|https?):/.test(range)
      ) {
        out.push({
          id: "PD-DEP-005",
          category: "dependencies",
          severity: "warning",
          title: "Unpinned dependency",
          message: `"${name}" uses "${range}", which can change without notice.`,
          file: "package.json",
          remediation: "Use a semver range (e.g. ^1.2.3) or an exact version.",
        });
      }
    }

    // Lockfile drift: a declared dependency missing from the lockfile means it was edited by hand.
    const lockfile = lockfiles.find((l) => l !== "bun.lockb");
    if (lockfile && !isWorkspaceRoot) {
      for (const name of Object.keys({ ...deps, ...dev })) {
        if ((deps[name] ?? dev[name])?.startsWith("workspace:")) continue;
        if (lockfileDeclares(ctx, lockfile, name) === false) {
          out.push({
            id: "PD-DEP-007",
            category: "dependencies",
            severity: "error",
            title: "Lockfile out of sync",
            message: `"${name}" is declared in package.json but missing from ${lockfile}.`,
            file: lockfile,
            remediation:
              "Run the package manager's install command and commit the updated lockfile. CI installs with a frozen lockfile will fail.",
          });
        }
      }
    }

    // Missing dependencies: imported in source but not declared anywhere.
    const declared = new Set(Object.keys(ctx.allDependencies()));
    if (pkg.name) declared.add(pkg.name);
    const aliases = aliasPrefixes(ctx);
    const reported = new Set<string>();
    for (const file of rootSourceFiles(ctx)) {
      const text = ctx.readText(file);
      if (!text) continue;
      for (const m of text.matchAll(IMPORT_RE)) {
        const spec = m[1]!;
        if (aliases.some((a) => spec.startsWith(a))) continue;
        const name = packageNameOf(spec);
        if (
          !name ||
          NODE_BUILTINS.has(name) ||
          NODE_BUILTINS.has(spec) ||
          declared.has(name) ||
          reported.has(name)
        )
          continue;
        // `@types/x` covers type-only imports of `x`; bundler-provided globals are excluded above.
        if (
          declared.has(`@types/${name.replace(/^@/, "").replace("/", "__")}`) &&
          /import\s+type/.test(m[0])
        )
          continue;
        reported.add(name);
        out.push({
          id: "PD-DEP-006",
          category: "dependencies",
          severity: "error",
          title: "Missing dependency",
          message: `"${name}" is imported but not declared in package.json.`,
          file,
          line: lineOf(text, m.index ?? 0),
          remediation: `Add it: ${ctx.detection.packageManager === "pnpm" ? "pnpm add" : ctx.detection.packageManager === "yarn" ? "yarn add" : "npm install"} ${name}. Undeclared packages only work by accident (hoisting) and break on clean installs.`,
        });
      }
    }

    // Scripts
    const scripts = pkg.scripts ?? {};
    const frameworks = ctx.detection.frameworks;
    const isApp = frameworks.some((f) =>
      [
        "Next.js",
        "Nuxt",
        "Angular",
        "Remix",
        "Astro",
        "SvelteKit",
        "Vue",
        "React",
        "Svelte",
      ].includes(f),
    );
    const isServer = frameworks.some((f) =>
      ["NestJS", "Express", "Fastify", "Koa", "Hono"].includes(f),
    );
    const usesTs = ctx.detection.languages.includes("TypeScript");
    if (!scripts.test || /no test specified/.test(scripts.test)) {
      out.push({
        id: "PD-SCR-001",
        category: "scripts",
        severity: "warning",
        title: "No test script",
        message: scripts.test
          ? "The test script is npm's placeholder that always fails."
          : "package.json has no test script.",
        file: "package.json",
        remediation:
          "Add a `test` script so CI and contributors can run the test suite with one command.",
      });
    }
    if ((isApp || (usesTs && !isWorkspaceRoot)) && !scripts.build) {
      out.push({
        id: "PD-SCR-002",
        category: "scripts",
        severity: "warning",
        title: "No build script",
        message: "This project needs a build step but package.json has no `build` script.",
        file: "package.json",
        remediation: "Add a `build` script (e.g. `tsc -p .`, `next build`, `vite build`).",
      });
    }
    if (isServer && !scripts.start) {
      out.push({
        id: "PD-SCR-003",
        category: "scripts",
        severity: "warning",
        title: "No start script",
        message: "Server applications should define how to start in production.",
        file: "package.json",
        remediation:
          "Add a `start` script, e.g. `node dist/main.js`. Most hosting platforms run `npm start` by default.",
      });
    }
    if (ctx.hasDependency("eslint") && !Object.keys(scripts).some((s) => s.startsWith("lint"))) {
      out.push({
        id: "PD-SCR-004",
        category: "scripts",
        severity: "info",
        title: "No lint script",
        message: "ESLint is installed but there is no `lint` script.",
        file: "package.json",
        remediation: 'Add "lint": "eslint ." so CI can enforce it.',
      });
    }
    return out;
  },
};
