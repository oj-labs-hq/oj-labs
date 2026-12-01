import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bench, describe } from "vitest";
import { diagnose } from "../src/core/diagnose.js";

// A synthetic 2,000-file project with a node_modules tree that must be skipped.
const root = mkdtempSync(join(tmpdir(), "pd-bench-"));
writeFileSync(
  join(root, "package.json"),
  JSON.stringify({ name: "bench", dependencies: { react: "18.0.0" } }),
);
for (let d = 0; d < 40; d++) {
  mkdirSync(join(root, "src", `mod${d}`), { recursive: true });
  for (let f = 0; f < 50; f++) {
    writeFileSync(
      join(root, "src", `mod${d}`, `f${f}.ts`),
      `import React from "react";\nexport const v${f} = process.env.FEATURE_${d}_${f} ?? ${f};\n`,
    );
  }
}
mkdirSync(join(root, "node_modules", "big"), { recursive: true });
for (let f = 0; f < 2000; f++) writeFileSync(join(root, "node_modules", "big", `${f}.js`), "x");

describe("Project Doctor scan", () => {
  bench(
    "diagnose a 2,000-file project",
    async () => {
      await diagnose({ root });
    },
    { iterations: 5 },
  );
});
