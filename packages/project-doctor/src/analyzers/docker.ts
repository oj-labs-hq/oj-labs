import { parse as parseYaml } from "yaml";
import type { Analyzer, Diagnostic } from "../core/types.js";

const DOCKERIGNORE = `node_modules
npm-debug.log*
.git
.env
.env.*
!.env.example
dist
coverage
*.log
Dockerfile*
docker-compose*.yml
`;

const SECRETISH = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)/i;
const COMPOSE_FILES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];

interface Instruction {
  cmd: string;
  args: string;
  line: number;
}

/** Parses a Dockerfile into instructions, joining backslash continuations. */
export function parseDockerfile(text: string): Instruction[] {
  const out: Instruction[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const start = i + 1;
    if (/^\s*(#|$)/.test(line)) continue;
    while (/\\\s*$/.test(line) && i + 1 < lines.length)
      line = line.replace(/\\\s*$/, " ") + lines[++i]!;
    const m = /^\s*([A-Za-z]+)\s+(.*)$/.exec(line);
    if (m) out.push({ cmd: m[1]!.toUpperCase(), args: m[2]!.trim(), line: start });
  }
  return out;
}

export const dockerAnalyzer: Analyzer = {
  id: "docker",
  name: "Docker",
  categories: ["docker", "security"],
  appliesTo: (ctx) => ctx.exists("Dockerfile") || COMPOSE_FILES.some((f) => ctx.exists(f)),
  run(ctx) {
    const out: Diagnostic[] = [];
    const dockerfiles = ctx
      .files()
      .filter((f) => /(^|\/)Dockerfile(\.[\w-]+)?$/.test(f.path))
      .map((f) => f.path);
    for (const file of dockerfiles) {
      const text = ctx.readText(file);
      if (!text) continue;
      const ins = parseDockerfile(text);
      const stages = new Set<string>();
      for (const i of ins.filter((x) => x.cmd === "FROM")) {
        const parts = i.args.split(/\s+/).filter((p) => !p.startsWith("--"));
        const image = parts[0] ?? "";
        const alias = /\bAS\s+(\S+)/i.exec(i.args)?.[1];
        if (alias) stages.add(alias.toLowerCase());
        if (stages.has(image.toLowerCase()) || image === "scratch" || image.startsWith("$"))
          continue;
        const tag = image.includes("@") ? "digest" : image.split("/").pop()!.split(":")[1];
        if (!tag || tag === "latest") {
          out.push({
            id: "PD-DOCKER-001",
            category: "docker",
            severity: "warning",
            title: "Unpinned base image",
            message: `${image} ${tag ? "uses the latest tag" : "has no tag"}, so builds change when upstream publishes.`,
            file,
            line: i.line,
            remediation: "Pin a specific version tag (e.g. node:22.12-alpine) or a digest.",
          });
        }
      }
      const finalStageStart = [...ins].reverse().find((x) => x.cmd === "FROM")?.line ?? 0;
      const finalStage = ins.filter((x) => x.line >= finalStageStart);
      const user = [...finalStage].reverse().find((x) => x.cmd === "USER");
      if (!user || /^(root|0)(:|$)/.test(user.args)) {
        out.push({
          id: "PD-DOCKER-002",
          category: "docker",
          severity: "warning",
          title: "Container runs as root",
          message: "The final image does not switch to a non-root user.",
          file,
          remediation: "Add `USER node` (official Node images) or create a dedicated user.",
        });
      }
      for (const i of ins.filter((x) => x.cmd === "ENV" || x.cmd === "ARG")) {
        // ENV KEY=value KEY2=value | ENV KEY value | ARG KEY=default
        const pairs = i.args.includes("=")
          ? [...i.args.matchAll(/([A-Za-z_][\w]*)=("[^"]*"|'[^']*'|\S+)/g)].map((m) => [
              m[1]!,
              m[2]!,
            ])
          : [i.args.split(/\s+/, 2) as [string, string]];
        for (const [key, value] of pairs) {
          if (
            !key ||
            !SECRETISH.test(key) ||
            !value ||
            /^\$\{?\w+\}?$/.test(value) ||
            value === '""' ||
            value === "''"
          )
            continue;
          out.push({
            id: "PD-DOCKER-005",
            category: "security",
            severity: "error",
            title: "Secret baked into image",
            message: `${i.cmd} ${key} has a hard-coded value; it is stored in the image layers and visible with docker history.`,
            file,
            line: i.line,
            remediation:
              "Pass secrets at runtime (environment, secret store) or use BuildKit `--mount=type=secret` during build.",
          });
        }
      }
      if (
        ins.some(
          (x) =>
            x.cmd === "RUN" &&
            /\bnpm\s+install\b/.test(x.args) &&
            !/\bnpm\s+install\s+-g\b/.test(x.args),
        ) &&
        ctx.exists("package-lock.json")
      ) {
        const line = ins.find((x) => x.cmd === "RUN" && /\bnpm\s+install\b/.test(x.args))!.line;
        out.push({
          id: "PD-DOCKER-006",
          category: "docker",
          severity: "info",
          title: "npm install in Dockerfile",
          message:
            "`npm install` may update the lockfile; `npm ci` installs exactly what is locked.",
          file,
          line,
          remediation: "Use `npm ci --omit=dev` for production images.",
        });
      }
      if (!ins.some((x) => x.cmd === "HEALTHCHECK") && ins.some((x) => x.cmd === "EXPOSE")) {
        out.push({
          id: "PD-DOCKER-007",
          category: "docker",
          severity: "info",
          title: "No HEALTHCHECK",
          message: "The image exposes a port but defines no health check.",
          file,
          remediation: "Add a HEALTHCHECK, or configure health checks in your orchestrator.",
        });
      }
    }

    if (dockerfiles.length) {
      const ignore = ctx.readText(".dockerignore");
      if (ignore === undefined) {
        out.push({
          id: "PD-DOCKER-003",
          category: "docker",
          severity: "warning",
          title: "No .dockerignore",
          message:
            "The whole directory (including node_modules, .git and .env files) is sent to the build context.",
          remediation: "Add a .dockerignore.",
          fix: {
            description: "Create .dockerignore with standard entries",
            safe: true,
            changes: [{ path: ".dockerignore", kind: "create", content: DOCKERIGNORE }],
          },
        });
      } else {
        const missing = [
          ".env",
          ".git",
          ...(ctx.exists("package.json") ? ["node_modules"] : []),
        ].filter((e) => !new RegExp(`^/?${e.replace(".", "\\.")}(/|\\*|\\s|$)`, "m").test(ignore));
        if (missing.length) {
          out.push({
            id: "PD-DOCKER-004",
            category: "docker",
            severity: missing.includes(".env") ? "warning" : "info",
            title: ".dockerignore is missing entries",
            message: `.dockerignore does not exclude: ${missing.join(", ")}.`,
            file: ".dockerignore",
            remediation: "Add the missing entries so secrets and large folders stay out of images.",
            fix: {
              description: `Append ${missing.join(", ")} to .dockerignore`,
              safe: true,
              changes: [
                {
                  path: ".dockerignore",
                  kind: "append",
                  content: `${ignore.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`,
                },
              ],
            },
          });
        }
      }
    }

    for (const file of COMPOSE_FILES.filter((f) => ctx.exists(f))) {
      let doc: { services?: Record<string, { image?: string; environment?: unknown }> } | undefined;
      try {
        doc = parseYaml(ctx.readText(file) ?? "") as typeof doc;
      } catch (err) {
        out.push({
          id: "PD-DOCKER-010",
          category: "docker",
          severity: "error",
          title: "Invalid compose file",
          message: `${file} is not valid YAML: ${(err as Error).message.split("\n")[0]}`,
          file,
          remediation: "Fix the YAML syntax.",
        });
        continue;
      }
      for (const [name, svc] of Object.entries(doc?.services ?? {})) {
        if (
          svc?.image &&
          (!svc.image.includes(":") || svc.image.endsWith(":latest")) &&
          !svc.image.includes("${")
        ) {
          out.push({
            id: "PD-DOCKER-008",
            category: "docker",
            severity: "warning",
            title: "Unpinned compose image",
            message: `Service "${name}" uses ${svc.image}.`,
            file,
            remediation: "Pin image versions in compose files too.",
          });
        }
        const env = svc?.environment;
        const entries: Array<[string, string]> = Array.isArray(env)
          ? env.map((e) => String(e).split(/=(.*)/s).slice(0, 2) as [string, string])
          : Object.entries((env ?? {}) as Record<string, unknown>).map(([k, v]) => [
              k,
              v == null ? "" : String(v),
            ]);
        for (const [key, value] of entries) {
          if (SECRETISH.test(key) && value && !value.includes("${")) {
            out.push({
              id: "PD-DOCKER-009",
              category: "security",
              severity: "warning",
              title: "Hard-coded secret in compose file",
              message: `Service "${name}" sets ${key} to a literal value.`,
              file,
              remediation: `Reference an environment variable instead: ${key}: \${${key}}. Acceptable only for throwaway local databases.`,
            });
          }
        }
      }
    }
    return out;
  },
};
