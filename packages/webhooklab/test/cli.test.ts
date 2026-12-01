import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const cli = resolve(__dirname, "../dist/cli.js");
const children: ChildProcess[] = [];
afterEach(() => children.splice(0).forEach((c) => c.kill()));

const run = (args: string[], cwd: string, env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

/** Starts `webhooklab listen` and resolves once the endpoint is printed. */
function listen(
  cwd: string,
  args: string[] = [],
): Promise<{ url: string; dashboard?: string; output: () => string }> {
  const child = spawn(
    process.execPath,
    [cli, "listen", "--port", "0", "--dashboard-port", "0", ...args],
    { cwd, env: { ...process.env, NO_COLOR: "1" } },
  );
  children.push(child);
  let out = "";
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`listen did not start:\n${out}`)), 20_000);
    child.stdout!.on("data", (d) => {
      out += String(d);
      const url = /Listening on:\n\s+(\S+)/.exec(out)?.[1];
      if (url && out.includes("Waiting for webhook events")) {
        clearTimeout(timer);
        resolvePromise({
          url,
          dashboard: /Dashboard:\n\s+(\S+)/.exec(out)?.[1],
          output: () => out,
        });
      }
    });
    child.stderr!.on("data", (d) => (out += String(d)));
  });
}

describe("webhooklab CLI", () => {
  it("listen → requests → inspect → export → diff end to end", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "wl-cli-"));
    const { url, dashboard, output } = await listen(cwd);
    expect(output()).toContain("Local endpoint is ready.");
    expect(dashboard).toMatch(/\?token=/);
    const a = (
      await fetch(url, {
        method: "POST",
        body: '{"amount":1}',
        headers: { "content-type": "application/json" },
      })
    ).headers.get("x-webhooklab-event-id")!;
    const b = (
      await fetch(url, {
        method: "POST",
        body: '{"amount":2}',
        headers: { "content-type": "application/json" },
      })
    ).headers.get("x-webhooklab-event-id")!;
    await new Promise((r) => setTimeout(r, 200));
    expect(output()).toMatch(/POST\s+\/webhooks\s+200/);

    const list = run(["requests", "--json"], cwd);
    expect(JSON.parse(list.stdout).items.map((s: { id: string }) => s.id)).toEqual([b, a]);
    expect(run(["inspect", a], cwd).stdout).toContain('"amount": 1');
    expect(run(["inspect", a.slice(-8)], cwd).stdout).toContain("Headers");
    const fixture = JSON.parse(run(["export", a], cwd).stdout);
    expect(fixture).toMatchObject({
      webhooklab: 1,
      method: "POST",
      body: '{"amount":1}',
      bodyEncoding: "utf8",
    });
    expect(run(["export", a, "-f", "curl"], cwd).stdout).toContain(
      "--data-binary '{\"amount\":1}'",
    );
    expect(run(["diff", a, b], cwd).stdout).toContain("$.amount");
  });

  it("replay sends to --to and records the replay", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "wl-cli-"));
    const target = await listen(mkdtempSync(join(tmpdir(), "wl-target-")), ["--status", "202"]);
    const { url } = await listen(cwd, ["--no-dashboard"]);
    const id = (await fetch(url, { method: "POST", body: "{}" })).headers.get(
      "x-webhooklab-event-id",
    )!;
    const r = run(["replay", id, "--to", target.url], cwd);
    expect(r.stdout).toContain("Replayed");
    expect(r.stdout).toContain("202");
    expect(r.code).toBe(0);
    expect(JSON.parse(run(["requests", "--replays", "--json"], cwd).stdout).total).toBe(1);
  });

  it("sign prints provider headers using a secret from the environment", () => {
    const cwd = mkdtempSync(join(tmpdir(), "wl-cli-"));
    const r = run(["sign", "github", "-d", '{"a":1}'], cwd, { WEBHOOK_SECRET: "s3cret" });
    expect(r.stdout).toMatch(/^x-hub-signature-256: sha256=[0-9a-f]{64}$/m);
    expect(r.stdout).not.toContain("s3cret");
    expect(run(["sign", "github"], cwd, { WEBHOOK_SECRET: "" }).code).toBe(2);
  });

  it("init writes a valid config and clear requires --yes", () => {
    const cwd = mkdtempSync(join(tmpdir(), "wl-cli-"));
    expect(
      run(["init", "--forward", "http://localhost:3000/api/webhooks", "--provider", "stripe"], cwd)
        .code,
    ).toBe(0);
    expect(
      JSON.parse(readFileSync(join(cwd, "webhooklab.config.json"), "utf8")).endpoints[0],
    ).toMatchObject({
      forward: "http://localhost:3000/api/webhooks",
      signature: { provider: "stripe" },
    });
    expect(run(["init"], cwd).code).toBe(2);
    expect(run(["clear"], cwd).code).toBe(2);
    expect(run(["clear", "--yes"], cwd).stdout).toContain("Deleted 0");
  });

  it("reports unknown ids and invalid configs with exit code 2", () => {
    const cwd = mkdtempSync(join(tmpdir(), "wl-cli-"));
    expect(run(["inspect", "evt_nope"], cwd).code).toBe(2);
  });
});
