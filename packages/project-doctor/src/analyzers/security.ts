import type { Analyzer, Diagnostic } from "../core/types.js";
import { lineOf } from "./helpers.js";

/**
 * Secret patterns. Only high-signal, provider-specific formats are `error`; the generic
 * assignment heuristic is a `warning` because it cannot verify what it found.
 * Matches are never printed: reports show the secret type and a 4-character prefix.
 */
export const SECRET_PATTERNS: Array<{ name: string; re: RegExp; severity: "error" | "warning" }> = [
  { name: "AWS access key ID", re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, severity: "error" },
  {
    name: "GitHub token",
    re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/g,
    severity: "error",
  },
  { name: "GitLab token", re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g, severity: "error" },
  { name: "Stripe live secret key", re: /\b(sk|rk)_live_[A-Za-z0-9]{20,}\b/g, severity: "error" },
  { name: "Paystack live secret key", re: /\bsk_live_[a-f0-9]{40}\b/g, severity: "error" },
  { name: "Slack token", re: /\bxox[abpors]-[A-Za-z0-9-]{10,}\b/g, severity: "error" },
  {
    name: "Slack webhook URL",
    re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g,
    severity: "error",
  },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, severity: "error" },
  {
    name: "OpenAI API key",
    re: /\bsk-(proj-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}\b/g,
    severity: "error",
  },
  { name: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{30,}\b/g, severity: "error" },
  { name: "npm token", re: /\bnpm_[A-Za-z0-9]{36}\b/g, severity: "error" },
  {
    name: "SendGrid API key",
    re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g,
    severity: "error",
  },
  {
    name: "Private key",
    re: /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/g,
    severity: "error",
  },
  {
    name: "Database URL with password",
    re: /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp):\/\/[^\s:@/'"]+:[^\s@/'"$]{3,}@[^\s'"]+/g,
    severity: "error",
  },
  {
    name: "Hard-coded credential",
    re: /\b(password|passwd|secret|api_?key|access_?token|auth_?token|client_?secret)\b["']?\s*[:=]\s*["']([^"'\s$]{8,})["']/gi,
    severity: "warning",
  },
];

const PLACEHOLDER =
  /(example|sample|placeholder|changeme|change_me|your[_-]|xxxx|\*\*\*|<|\$\{|dummy|fake|test|redacted|password123)/i;
const SKIP_FILE =
  /(^|\/)(\.env(\..*)?|.*\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|.*\.min\.(js|css)|.*\.map|.*\.(png|jpe?g|gif|ico|woff2?|ttf|pdf|zip|gz))$/i;

export function maskMatch(value: string): string {
  return `${value.slice(0, 4)}${"•".repeat(6)}`;
}

export const securityAnalyzer: Analyzer = {
  id: "security",
  name: "Secrets and security configuration",
  categories: ["security"],
  appliesTo: () => true,
  run(ctx) {
    const out: Diagnostic[] = [];
    const tracked = ctx.trackedFiles();

    for (const f of ctx.files()) {
      if (SKIP_FILE.test(f.path) || f.size > 512_000) continue;
      if (/\.(pem|key|p12|pfx)$/i.test(f.path) && !/\.pub$/.test(f.path)) {
        out.push({
          id: "PD-SEC-003",
          category: "security",
          severity: tracked?.has(f.path) ? "error" : "warning",
          title: "Private key file in project",
          message: `${f.path} looks like a private key${tracked?.has(f.path) ? " and is committed to git" : ""}.`,
          file: f.path,
          remediation:
            "Move keys to a secret manager. If it was committed, rotate it and purge it from history.",
        });
        continue;
      }
      const text = ctx.readText(f.path, 512_000);
      if (!text) continue;
      for (const pattern of SECRET_PATTERNS) {
        pattern.re.lastIndex = 0;
        for (const m of text.matchAll(pattern.re)) {
          const value = m[2] && pattern.name === "Hard-coded credential" ? m[2] : m[0];
          if (pattern.severity === "warning" && PLACEHOLDER.test(value)) continue;
          if (pattern.name === "Database URL with password" && PLACEHOLDER.test(m[0])) continue;
          out.push({
            id: pattern.severity === "error" ? "PD-SEC-001" : "PD-SEC-004",
            category: "security",
            severity: pattern.severity,
            title:
              pattern.severity === "error"
                ? "Secret committed in source"
                : "Possible hard-coded credential",
            message: `${pattern.name} found (${maskMatch(value)}).`,
            file: f.path,
            line: lineOf(text, m.index ?? 0),
            remediation:
              pattern.severity === "error"
                ? "Revoke and rotate the secret now, move it to an environment variable or secret manager, and purge it from git history."
                : "Load the value from configuration instead of source code. Ignore this if it is a test fixture.",
          });
          break; // one finding per pattern per file keeps reports readable
        }
      }
    }

    if (tracked) {
      for (const p of tracked) {
        if (/(^|\/)\.env(\.[\w-]+)?$/.test(p) && !/\.(example|sample|template|dist)$/.test(p)) {
          out.push({
            id: "PD-SEC-002",
            category: "security",
            severity: "error",
            title: "Environment file committed",
            message: `${p} is tracked by git; anyone with repository access can read its values.`,
            file: p,
            remediation: `Run \`git rm --cached ${p}\`, add it to .gitignore, and rotate every secret it contained.`,
          });
        }
      }
    }

    // Framework-specific production settings
    for (const settings of ctx
      .files()
      .filter((f) => /(^|\/)settings(\/[\w]+)?\.py$/.test(f.path))
      .map((f) => f.path)) {
      const text = ctx.readText(settings) ?? "";
      const debug = /^\s*DEBUG\s*=\s*True\b/m.exec(text);
      if (debug && !/production/i.test(settings)) {
        out.push({
          id: "PD-SEC-005",
          category: "security",
          severity: "warning",
          title: "Django DEBUG enabled",
          message:
            "DEBUG = True is hard-coded; tracebacks and settings leak if this reaches production.",
          file: settings,
          line: lineOf(text, debug.index),
          remediation:
            "Read DEBUG from the environment: DEBUG = os.environ.get('DJANGO_DEBUG') == '1'.",
        });
      }
      const key = /^\s*SECRET_KEY\s*=\s*["']([^"']+)["']/m.exec(text);
      if (key && !/get_random_secret_key|environ|getenv/.test(key[0])) {
        out.push({
          id: "PD-SEC-005",
          category: "security",
          severity: "error",
          title: "Django SECRET_KEY in source",
          message: `SECRET_KEY is hard-coded (${maskMatch(key[1]!)}).`,
          file: settings,
          line: lineOf(text, key.index),
          remediation: "Load SECRET_KEY from the environment and rotate the committed value.",
        });
      }
      if (/^\s*ALLOWED_HOSTS\s*=\s*\[\s*["']\*["']\s*\]/m.test(text)) {
        out.push({
          id: "PD-SEC-005",
          category: "security",
          severity: "warning",
          title: "Django ALLOWED_HOSTS allows any host",
          message: "ALLOWED_HOSTS = ['*'] enables host-header attacks.",
          file: settings,
          remediation: "List your real domains.",
        });
      }
    }
    const laravelProd = ctx.readText(".env.production");
    if (
      ctx.detection.frameworks.includes("Laravel") &&
      laravelProd &&
      /^\s*APP_DEBUG\s*=\s*true/im.test(laravelProd)
    ) {
      out.push({
        id: "PD-SEC-006",
        category: "security",
        severity: "error",
        title: "Laravel APP_DEBUG enabled in production",
        message:
          ".env.production sets APP_DEBUG=true, exposing stack traces and environment details.",
        file: ".env.production",
        remediation: "Set APP_DEBUG=false in production.",
      });
    }
    return out;
  },
};
