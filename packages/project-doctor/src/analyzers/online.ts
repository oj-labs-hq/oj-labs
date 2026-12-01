import semver from "semver";
import type { ProjectContext } from "../core/context.js";
import type { Analyzer, Diagnostic } from "../core/types.js";

const REGISTRY = "https://registry.npmjs.org";

async function withTimeout<T>(
  ctx: ProjectContext,
  url: string,
  init: RequestInit = {},
): Promise<T | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await ctx.fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { accept: "application/json", ...(init.headers ?? {}) },
    });
    if (!res.ok) return undefined;
    return (await res.json()) as T;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs `fn` over items with bounded concurrency. */
async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]!);
      }
    }),
  );
  return results;
}

/**
 * Network checks, enabled only with --online. The only data sent is package names and
 * declared version ranges, to the public npm registry. No source code or values leave the machine.
 */
export const onlineAnalyzer: Analyzer = {
  id: "online",
  name: "Registry checks (outdated packages, advisories)",
  categories: ["dependencies", "security"],
  appliesTo: (ctx) => ctx.online && Boolean(ctx.packageJson),
  async run(ctx) {
    const out: Diagnostic[] = [];
    const pkg = ctx.packageJson!;
    const declared = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
      .filter(([, range]) => semver.validRange(range) && !range.startsWith("workspace:"))
      .slice(0, 300);

    const latest = await pool(declared, 8, async ([name]) =>
      withTimeout<{ version?: string }>(ctx, `${REGISTRY}/${name.replace("/", "%2F")}/latest`),
    );
    declared.forEach(([name, range], i) => {
      const current = semver.minVersion(range);
      const newest = latest[i]?.version;
      if (!current || !newest || !semver.valid(newest)) return;
      if (semver.major(newest) > semver.major(current)) {
        out.push({
          id: "PD-DEP-008",
          category: "dependencies",
          severity: "warning",
          title: "Outdated dependency (major)",
          message: `${name} is declared as ${range}; the latest release is ${newest}.`,
          file: "package.json",
          remediation: `Review the ${name} changelog and upgrade; staying several majors behind makes security fixes harder to adopt.`,
        });
      }
    });

    const body: Record<string, string[]> = {};
    for (const [name, range] of declared) {
      const v = semver.minVersion(range);
      if (v) body[name] = [v.version];
    }
    const advisories = await withTimeout<
      Record<
        string,
        Array<{ title: string; severity: string; url: string; vulnerable_versions: string }>
      >
    >(ctx, `${REGISTRY}/-/npm/v1/security/advisories/bulk`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    for (const [name, list] of Object.entries(advisories ?? {})) {
      for (const adv of list ?? []) {
        out.push({
          id: "PD-SEC-007",
          category: "security",
          severity: adv.severity === "critical" || adv.severity === "high" ? "error" : "warning",
          title: "Known vulnerability",
          message: `${name}@${body[name]?.[0]} (${adv.severity}): ${adv.title}`,
          file: "package.json",
          remediation: `Upgrade ${name} outside ${adv.vulnerable_versions}. Details: ${adv.url}`,
        });
      }
    }
    if (latest.every((l) => l === undefined) && declared.length > 0) {
      out.push({
        id: "PD-NET-001",
        category: "dependencies",
        severity: "info",
        title: "Registry unreachable",
        message:
          "--online was requested but the npm registry could not be reached; outdated and advisory checks were skipped.",
        remediation: "Check network access or proxy settings and retry.",
      });
    }
    return out;
  },
};
