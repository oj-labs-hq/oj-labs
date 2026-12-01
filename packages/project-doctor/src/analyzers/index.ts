import type { Analyzer } from "../core/types.js";
import { buildAnalyzer, deploymentAnalyzer } from "./build.js";
import { ciAnalyzer } from "./ci.js";
import { dockerAnalyzer } from "./docker.js";
import { environmentAnalyzer } from "./environment.js";
import { gitAnalyzer } from "./git.js";
import { lintingAnalyzer } from "./linting.js";
import { nodeAnalyzer } from "./node.js";
import { onlineAnalyzer } from "./online.js";
import { securityAnalyzer } from "./security.js";
import { structureAnalyzer } from "./structure.js";
import { typescriptAnalyzer } from "./typescript.js";

export const builtinAnalyzers: Analyzer[] = [
  structureAnalyzer,
  nodeAnalyzer,
  environmentAnalyzer,
  typescriptAnalyzer,
  lintingAnalyzer,
  gitAnalyzer,
  dockerAnalyzer,
  ciAnalyzer,
  securityAnalyzer,
  buildAnalyzer,
  deploymentAnalyzer,
  onlineAnalyzer,
];

export {
  buildAnalyzer,
  ciAnalyzer,
  deploymentAnalyzer,
  dockerAnalyzer,
  environmentAnalyzer,
  gitAnalyzer,
  lintingAnalyzer,
  nodeAnalyzer,
  onlineAnalyzer,
  securityAnalyzer,
  structureAnalyzer,
  typescriptAnalyzer,
};
