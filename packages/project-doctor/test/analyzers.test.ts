import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diagnose } from "../src/core/diagnose.js";
import { fakeSecrets, makeProject } from "./helpers.js";

const ids = async (root: string, online = false, fetchImpl?: typeof fetch) =>
  (await diagnose({ root, online, fetch: fetchImpl })).diagnostics.map((d) => d.id);

const nextApp = {
  "package.json": {
    name: "my-application",
    private: true,
    packageManager: "pnpm@9.15.4",
    engines: { node: ">=20" },
    scripts: {
      dev: "next dev",
      build: "next build",
      start: "next start",
      test: "vitest run",
      lint: "eslint .",
    },
    dependencies: { next: "15.1.0", react: "19.0.0", "react-dom": "19.0.0" },
    devDependencies: { typescript: "5.7.2", eslint: "9.17.0", vitest: "2.1.8", prettier: "3.4.2" },
  },
  "pnpm-lock.yaml":
    "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      next:\n        specifier: 15.1.0\n      react:\n        specifier: 19.0.0\n      react-dom:\n        specifier: 19.0.0\n    devDependencies:\n      typescript:\n        specifier: 5.7.2\n      eslint:\n        specifier: 9.17.0\n      vitest:\n        specifier: 2.1.8\n      prettier:\n        specifier: 3.4.2\n",
  "tsconfig.json":
    '{\n  // comments are allowed\n  "compilerOptions": { "strict": true, "paths": { "@/*": ["./src/*"] } },\n}\n',
  "eslint.config.mjs": "export default [];\n",
  ".prettierrc": "{}\n",
  ".editorconfig": "root = true\n",
  "README.md": "# my-application\n",
  ".gitignore": "node_modules/\n.env*\n!.env.example\n.next/\n",
  ".env.example": "DATABASE_URL=\nNEXT_PUBLIC_API_URL=\n",
  ".github/workflows/ci.yml":
    "name: CI\non: [push]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: pnpm test\n",
  "src/app/page.tsx":
    'import { db } from "@/lib/db";\nimport Link from "next/link";\nexport default function Page() { return process.env.NEXT_PUBLIC_API_URL; }\n',
  "src/lib/db.ts": "export const db = process.env.DATABASE_URL;\n",
};

describe("detection and a healthy project", () => {
  it("detects Next.js, TypeScript and pnpm and finds no errors or warnings", async () => {
    const root = makeProject(nextApp, { git: true });
    const report = await diagnose({ root });
    expect(report.detection).toMatchObject({
      name: "my-application",
      primary: "Next.js",
      packageManager: "pnpm",
    });
    expect(report.detection.languages).toEqual(expect.arrayContaining(["TypeScript", "Node.js"]));
    expect(report.diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
    expect(report.score).toBe(100);
  });

  it.each([
    [{ "requirements.txt": "django==5.1\npsycopg==3.2\n", "manage.py": "" }, "Django"],
    [{ "pyproject.toml": "[project]\ndependencies = ['fastapi']\n" }, "FastAPI"],
    [{ "composer.json": { require: { "laravel/framework": "^11.0" } } }, "Laravel"],
    [{ "go.mod": "module x\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.10.0\n" }, "Gin"],
    [{ "package.json": { dependencies: { "@nestjs/core": "10.0.0" } } }, "NestJS"],
    [{ "package.json": { dependencies: { nuxt: "3.0.0" } } }, "Nuxt"],
    [{ "package.json": { dependencies: { "@angular/core": "19.0.0" } } }, "Angular"],
  ])("detects %s", async (files, framework) => {
    const report = await diagnose({ root: makeProject(files as Record<string, string | object>) });
    expect(report.detection.frameworks).toContain(framework);
  });
});

describe("dependencies", () => {
  it("finds imported-but-undeclared packages and ignores aliases and builtins", async () => {
    const root = makeProject({
      ...nextApp,
      "src/lib/mail.ts":
        'import nodemailer from "nodemailer";\nimport { readFile } from "node:fs";\nimport path from "path";\nconst z = await import("zod");\nimport "@/styles";\n',
    });
    const report = await diagnose({ root });
    const missing = report.diagnostics.filter((d) => d.id === "PD-DEP-006");
    expect(missing.map((d) => d.message)).toEqual([
      '"nodemailer" is imported but not declared in package.json.',
      '"zod" is imported but not declared in package.json.',
    ]);
    expect(missing[0]).toMatchObject({ file: "src/lib/mail.ts", line: 1, severity: "error" });
  });

  it("detects lockfile drift, multiple lockfiles and unpinned ranges", async () => {
    const pkg = {
      ...nextApp["package.json"],
      dependencies: { ...nextApp["package.json"].dependencies, lodash: "*" },
    };
    const root = makeProject({ ...nextApp, "package.json": pkg, "package-lock.json": "{}" });
    const found = await ids(root);
    expect(found).toEqual(expect.arrayContaining(["PD-DEP-005", "PD-DEP-002", "PD-DEP-007"]));
  });

  it("reports invalid package.json without crashing other analyzers", async () => {
    const root = makeProject({ "package.json": "{ invalid", "README.md": "# x" });
    const report = await diagnose({ root });
    expect(report.diagnostics.find((d) => d.id === "PD-DEP-009")?.severity).toBe("error");
  });

  it("flags missing scripts for a server app", async () => {
    const root = makeProject({
      "package.json": {
        name: "api",
        dependencies: { express: "4.0.0" },
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      },
    });
    expect(await ids(root)).toEqual(expect.arrayContaining(["PD-SCR-001", "PD-SCR-003"]));
  });
});

describe("environment variables", () => {
  it("compares .env files with .env.example without printing values", async () => {
    const root = makeProject(
      {
        ...nextApp,
        ".env.example": "DATABASE_URL=\nNEXT_PUBLIC_API_URL=\nSTRIPE_KEY=\n",
        ".env.production":
          "DATABASE_URL=postgres://u:supersecretvalue@db/prod\nNEXT_PUBLIC_API_URL=\nEXTRA_FLAG=1\n",
        "src/lib/pay.ts": "export const k = process.env.STRIPE_WEBHOOK_SECRET;\n",
      },
      { git: true },
    );
    const report = await diagnose({ root });
    const byId = (id: string) => report.diagnostics.filter((d) => d.id === id);
    expect(byId("PD-ENV-002")[0]).toMatchObject({ file: ".env.production", severity: "error" });
    expect(byId("PD-ENV-002")[0]!.message).toContain("STRIPE_KEY");
    expect(byId("PD-ENV-003")[0]!.message).toContain("EXTRA_FLAG");
    expect(byId("PD-ENV-004")[0]!.message).toContain("NEXT_PUBLIC_API_URL");
    expect(byId("PD-ENV-005")[0]).toMatchObject({ file: "src/lib/pay.ts", line: 1 });
    expect(JSON.stringify(report)).not.toContain("supersecretvalue");
  });

  it("proposes creating .env.example from key names only", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      ".env": "API_TOKEN=abc123secret\n",
      "index.js": "process.env.PORT_NUMBER\n",
    });
    const d = (await diagnose({ root })).diagnostics.find((x) => x.id === "PD-ENV-001")!;
    expect(d.fix?.changes[0]?.content).toContain("API_TOKEN=\n");
    expect(d.fix?.changes[0]?.content).toContain("PORT_NUMBER=");
    expect(d.fix?.changes[0]?.content).not.toContain("abc123secret");
  });

  it("flags env files that git would not ignore", async () => {
    const root = makeProject(
      { "package.json": { name: "x" }, ".gitignore": "node_modules/\n", ".env.example": "A=\n" },
      { git: true },
    );
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(root, ".env"), "A=1\n");
    expect(await ids(root)).toContain("PD-ENV-006");
  });
});

describe("secrets and security", () => {
  it("detects provider tokens, private keys and committed env files, masking values", async () => {
    const root = makeProject(
      {
        "package.json": { name: "x" },
        "src/config.js": `const aws = "${fakeSecrets.aws}";\nconst gh = "${fakeSecrets.github}";\n`,
        "src/pay.js": `export const stripe = "${fakeSecrets.stripe}";\n`,
        "deploy/id_rsa.pem": fakeSecrets.privateKey,
        ".env": "SECRET=1\n",
      },
      { git: true },
    );
    const report = await diagnose({ root });
    const secrets = report.diagnostics.filter((d) => d.id === "PD-SEC-001");
    expect(secrets.map((d) => d.file).sort()).toEqual([
      "src/config.js",
      "src/config.js",
      "src/pay.js",
    ]);
    expect(report.diagnostics.find((d) => d.id === "PD-SEC-003")?.severity).toBe("error");
    expect(report.diagnostics.find((d) => d.id === "PD-SEC-002")?.file).toBe(".env");
    const serialized = JSON.stringify(report);
    for (const s of [fakeSecrets.aws, fakeSecrets.github, fakeSecrets.stripe])
      expect(serialized).not.toContain(s);
  });

  it("ignores obvious placeholders for the generic credential heuristic", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      "a.js": 'const password = "your_password_here";\nconst apiKey = "realLookingValue9";\n',
    });
    const found = (await diagnose({ root })).diagnostics.filter((d) => d.id === "PD-SEC-004");
    expect(found).toHaveLength(1);
    expect(found[0]!.line).toBe(2);
  });

  it("flags Django production misconfiguration", async () => {
    const root = makeProject({
      "requirements.txt": "django==5.1\n",
      "app/settings.py":
        "DEBUG = True\nSECRET_KEY = 'django-insecure-abcdefghijk'\nALLOWED_HOSTS = ['*']\n",
    });
    const titles = (await diagnose({ root })).diagnostics
      .filter((d) => d.id === "PD-SEC-005")
      .map((d) => d.title);
    expect(titles).toEqual(
      expect.arrayContaining([
        "Django DEBUG enabled",
        "Django SECRET_KEY in source",
        "Django ALLOWED_HOSTS allows any host",
      ]),
    );
  });
});

describe("TypeScript, Docker, CI and git", () => {
  it("flags loose TypeScript and offers an unsafe fix that preserves comments", async () => {
    const root = makeProject({
      "package.json": { name: "x", devDependencies: { typescript: "5.0.0" } },
      "tsconfig.json": '{\n  // keep me\n  "compilerOptions": {\n    "target": "es2022"\n  }\n}\n',
      "a.ts": "",
    });
    const d = (await diagnose({ root })).diagnostics.find((x) => x.id === "PD-TS-002")!;
    expect(d.fix?.safe).toBe(false);
    expect(d.fix?.changes[0]?.content).toContain("// keep me");
    expect(d.fix?.changes[0]?.content).toContain('"strict": true');
  });

  it("resolves strict through a relative extends", async () => {
    const root = makeProject({
      "package.json": { name: "x", devDependencies: { typescript: "5" } },
      "tsconfig.base.json": '{ "compilerOptions": { "strict": true } }',
      "tsconfig.json": '{ "extends": "./tsconfig.base.json" }',
      "a.ts": "",
    });
    expect(await ids(root)).not.toContain("PD-TS-002");
  });

  it("inspects Dockerfiles and compose files", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      "package-lock.json": "{}",
      Dockerfile:
        'FROM node:latest AS build\nENV API_KEY=abcd1234\nRUN npm install\nFROM build\nEXPOSE 3000\nCMD ["node", "index.js"]\n',
      "docker-compose.yml":
        "services:\n  db:\n    image: postgres\n    environment:\n      POSTGRES_PASSWORD: hunter2\n",
    });
    expect(await ids(root)).toEqual(
      expect.arrayContaining([
        "PD-DOCKER-001",
        "PD-DOCKER-002",
        "PD-DOCKER-003",
        "PD-DOCKER-005",
        "PD-DOCKER-006",
        "PD-DOCKER-007",
        "PD-DOCKER-008",
        "PD-DOCKER-009",
      ]),
    );
  });

  it("inspects GitHub workflows", async () => {
    const root = makeProject({
      "package.json": { name: "x", engines: { node: ">=22" } },
      ".github/workflows/ci.yml":
        "on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@main\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 18\n      - run: npm run build\n",
      ".github/workflows/broken.yml": "on: [push\n",
    });
    expect(await ids(root)).toEqual(
      expect.arrayContaining(["PD-CI-002", "PD-CI-003", "PD-CI-004", "PD-CI-005", "PD-CI-006"]),
    );
  });

  it("checks .gitignore coverage", async () => {
    expect(await ids(makeProject({ "package.json": { name: "x" } }))).toContain("PD-GIT-002");
    expect(
      await ids(makeProject({ "package.json": { name: "x" }, ".gitignore": "dist/\n" })),
    ).toContain("PD-GIT-003");
  });
});

describe("online checks (mocked registry)", () => {
  it("reports outdated majors and advisories using only names and versions", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      requests.push({ url: String(url), body: init?.body as string | undefined });
      if (String(url).endsWith("/latest"))
        return new Response(JSON.stringify({ version: "5.0.0" }), { status: 200 });
      return new Response(
        JSON.stringify({
          lodash: [
            {
              title: "Prototype pollution",
              severity: "high",
              url: "https://example.test/adv",
              vulnerable_versions: "<4.17.21",
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const root = makeProject({
      "package.json": { name: "x", dependencies: { lodash: "^4.17.0" } },
    });
    const report = await diagnose({ root, online: true, fetch: fakeFetch });
    expect(report.diagnostics.find((d) => d.id === "PD-DEP-008")?.message).toContain("5.0.0");
    expect(report.diagnostics.find((d) => d.id === "PD-SEC-007")?.severity).toBe("error");
    expect(requests.every((r) => r.url.startsWith("https://registry.npmjs.org/"))).toBe(true);
    expect(JSON.parse(requests.find((r) => r.body)!.body!)).toEqual({ lodash: ["4.17.0"] });
  });

  it("degrades gracefully when the registry is unreachable", async () => {
    const failing = (async () => {
      throw new Error("ENOTFOUND");
    }) as typeof fetch;
    const root = makeProject({
      "package.json": { name: "x", dependencies: { lodash: "^4.17.0" } },
    });
    expect(await ids(root, true, failing)).toContain("PD-NET-001");
  });

  it("never touches the network without --online", async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;
    await diagnose({
      root: makeProject({ "package.json": { name: "x", dependencies: { a: "1.0.0" } } }),
      fetch: spy,
    });
    expect(called).toBe(false);
  });
});

describe("configuration and robustness", () => {
  it("applies rule overrides and disabled analyzers", async () => {
    const root = makeProject({ "package.json": { name: "x" } });
    const report = await diagnose({
      root,
      config: { rules: { "PD-GIT-002": "off", "PD-STR-001": "error" }, disable: ["ci"] },
    });
    expect(report.diagnostics.map((d) => d.id)).not.toContain("PD-GIT-002");
    expect(report.diagnostics.find((d) => d.id === "PD-STR-001")?.severity).toBe("error");
    expect(report.stats.analyzers).not.toContain("ci");
  });

  it("does not scan node_modules or build output", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      "node_modules/pkg/index.js": `const k = "${fakeSecrets.aws}";`,
      "dist/out.js": `"${fakeSecrets.aws}"`,
    });
    expect(await ids(root)).not.toContain("PD-SEC-001");
  });

  it("handles Windows-style CRLF files", async () => {
    const root = makeProject({
      "package.json": { name: "x" },
      ".env.example": "A=\r\nB=\r\n",
      ".env": "A=1\r\n",
    });
    const d = (await diagnose({ root })).diagnostics.find((x) => x.id === "PD-ENV-002");
    expect(d?.message).toContain(": B.");
  });

  it("produces identical scores for identical projects", async () => {
    const a = await diagnose({ root: makeProject(nextApp) });
    const b = await diagnose({ root: makeProject(nextApp) });
    expect(a.score).toBe(b.score);
    expect(a.diagnostics.map((d) => d.id)).toEqual(b.diagnostics.map((d) => d.id));
    expect(readFileSync).toBeDefined();
  });
});
