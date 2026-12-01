import { basename } from "node:path";
import type { ProjectContext } from "./context.js";
import type { Detection } from "./types.js";

/** Framework signatures in priority order: the first match becomes the primary framework. */
const NODE_FRAMEWORKS: Array<[string, string]> = [
  ["next", "Next.js"],
  ["nuxt", "Nuxt"],
  ["@angular/core", "Angular"],
  ["@nestjs/core", "NestJS"],
  ["@remix-run/node", "Remix"],
  ["astro", "Astro"],
  ["@sveltejs/kit", "SvelteKit"],
  ["vue", "Vue"],
  ["react", "React"],
  ["svelte", "Svelte"],
  ["fastify", "Fastify"],
  ["express", "Express"],
  ["koa", "Koa"],
  ["hono", "Hono"],
];

function readLines(ctx: ProjectContext, path: string): string {
  return (ctx.readText(path) ?? "").toLowerCase();
}

export function detectPackageManager(ctx: ProjectContext): string | undefined {
  const declared = ctx.packageJson?.packageManager?.split("@")[0];
  if (declared) return declared;
  if (ctx.exists("pnpm-lock.yaml")) return "pnpm";
  if (ctx.exists("yarn.lock")) return "yarn";
  if (ctx.exists("bun.lockb") || ctx.exists("bun.lock")) return "bun";
  if (ctx.exists("package-lock.json")) return "npm";
  if (ctx.exists("poetry.lock")) return "poetry";
  if (ctx.exists("Pipfile.lock") || ctx.exists("Pipfile")) return "pipenv";
  if (ctx.exists("uv.lock")) return "uv";
  if (ctx.exists("composer.json")) return "composer";
  if (ctx.exists("go.mod")) return "go modules";
  if (ctx.exists("package.json")) return "npm";
  return undefined;
}

export function detect(ctx: ProjectContext): Detection {
  const languages = new Set<string>();
  const frameworks: string[] = [];
  const databases = new Set<string>();
  const tools = new Set<string>();
  const pkg = ctx.packageJson;
  const deps = ctx.allDependencies();
  const files = ctx.files();
  const has = (ext: RegExp) => files.some((f) => ext.test(f.path));

  if (pkg) {
    languages.add("JavaScript");
    if (deps.typescript || ctx.exists("tsconfig.json") || has(/\.tsx?$/))
      languages.add("TypeScript");
    languages.add("Node.js");
    for (const [dep, name] of NODE_FRAMEWORKS) if (deps[dep]) frameworks.push(name);
    if (deps.pg || deps.postgres || deps["@neondatabase/serverless"]) databases.add("PostgreSQL");
    if (deps.mysql2 || deps.mysql) databases.add("MySQL");
    if (deps.mongodb || deps.mongoose) databases.add("MongoDB");
    if (deps.redis || deps.ioredis || deps.bullmq) databases.add("Redis");
    if (deps["better-sqlite3"] || deps.sqlite3) databases.add("SQLite");
    if (deps.prisma || deps["@prisma/client"]) tools.add("Prisma");
    if (deps.eslint) tools.add("ESLint");
    if (deps.prettier) tools.add("Prettier");
    if (deps.vitest) tools.add("Vitest");
    if (deps.jest) tools.add("Jest");
  }

  const pythonDeps =
    readLines(ctx, "requirements.txt") +
    readLines(ctx, "pyproject.toml") +
    readLines(ctx, "Pipfile");
  if (pythonDeps || has(/\.py$/)) {
    languages.add("Python");
    if (/\bdjango\b/.test(pythonDeps) || ctx.exists("manage.py")) frameworks.push("Django");
    if (/\bfastapi\b/.test(pythonDeps)) frameworks.push("FastAPI");
    if (/\bflask\b/.test(pythonDeps)) frameworks.push("Flask");
    if (/psycopg|asyncpg/.test(pythonDeps)) databases.add("PostgreSQL");
    if (/mysqlclient|pymysql/.test(pythonDeps)) databases.add("MySQL");
  }

  const composer = ctx.readJson<{ require?: Record<string, string> }>("composer.json").value;
  if (composer || has(/\.php$/)) {
    languages.add("PHP");
    if (composer?.require?.["laravel/framework"] || ctx.exists("artisan"))
      frameworks.push("Laravel");
    if (composer?.require?.["symfony/framework-bundle"]) frameworks.push("Symfony");
  }

  if (ctx.exists("go.mod")) {
    languages.add("Go");
    const gomod = readLines(ctx, "go.mod");
    if (gomod.includes("github.com/gin-gonic/gin")) frameworks.push("Gin");
    if (gomod.includes("github.com/labstack/echo")) frameworks.push("Echo");
    if (gomod.includes("github.com/jackc/pgx") || gomod.includes("github.com/lib/pq"))
      databases.add("PostgreSQL");
  }

  const composeFile = [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
  ].find((f) => ctx.exists(f));
  if (ctx.exists("Dockerfile") || composeFile) tools.add("Docker");
  if (composeFile) {
    const compose = readLines(ctx, composeFile);
    if (/image:\s*["']?(postgres|postgis)/.test(compose)) databases.add("PostgreSQL");
    if (/image:\s*["']?(mysql|mariadb)/.test(compose)) databases.add("MySQL");
    if (/image:\s*["']?redis/.test(compose)) databases.add("Redis");
  }
  if (ctx.exists(".github/workflows")) tools.add("GitHub Actions");
  if (ctx.exists(".gitlab-ci.yml")) tools.add("GitLab CI");

  const name =
    pkg?.name ?? composer?.["name" as keyof typeof composer]?.toString() ?? basename(ctx.root);
  return {
    name,
    languages: [...languages],
    frameworks,
    packageManager: detectPackageManager(ctx),
    databases: [...databases],
    tools: [...tools],
    primary: frameworks[0] ?? (languages.has("TypeScript") ? "TypeScript" : [...languages][0]),
  };
}
