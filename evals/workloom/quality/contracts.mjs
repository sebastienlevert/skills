import { cp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const contracts = {
  'repo-sheet-calc': 'sheet-calc',
  'repo-task-graph': 'task-graph',
};

export function qualityContract(id) {
  const name = contracts[id];
  const checkCounts = name === 'sheet-calc'
    ? { serialization: 1, validation: 2, semantics: 1, composition: 1, resources: 1 }
    : { scheduling: 2, serialization: 1, api: 1, composition: 1, formatting: 1 };
  return name ? { probe: join(root, `${name}.probe.mjs`), testName: `${name}-quality.test.mjs`,
    checkCounts, groups: Object.keys(checkCounts) } : null;
}

export const QUALITY_GUIDANCE =
  'Quality is established by behavior, not by test count or a completion claim. ' +
  'Before editing, identify type/rule combinations, competing validation errors, public exports, exact ' +
  'serialization and round-trips, and the path from a component through its consumer. ' +
  'Use the supplied boundary contract alongside the ordinary acceptance tests. Reuse coverage that proves ' +
  'the behavior; add focused tests for uncovered behavior rather than copying the supplied tests. ' +
  'A graph-only check does not prove evaluation works; a round-trip alone does not prove canonical output. ' +
  'Do not invent unspecified dialects, token shapes or performance guarantees. ' +
  'Task-graph tokenize(value) is the public interpolation lexer: it returns {tokens: [...]}, where tokens ' +
  'are literal strings or {ref: name}; $$ becomes a literal dollar. A malformed value returns {error: message}. ' +
  'For example, pre $$ ${x} end gives {tokens: ["pre $ ", {ref: "x"}, " end"]}. ' +
  'Names permitted by the public grammar remain valid even when they match object-prototype properties. ' +
  'Taskfile round-trips include large finite integer fields and interpolation-created padding when an ' +
  'existing empty variable can represent it; do not add variables or invent a new quoting dialect. ' +
  'Sheet-calc resource acceptance is sparse evaluation/analysis through A1:ZZZ9999 (two defined cells) ' +
  'plus a 9999-cell dependency chain, in a Node ' +
  'child with 128 MiB old-space and a 10-second wall deadline; this is not a guarantee for every valid sheet. ' +
  'The limit constrains public behavior, not internal representation; keep public array arguments compatible. ' +
  'Batch the boundary checks in one runner after coherent edits; rerun only invalidated checks. ' +
  'Finish with the protected full gate on the stable tree, not repeated full-suite loops.';

export function acceptancePaths(item) {
  const contract = qualityContract(item.id);
  return [...item.acceptanceTests, ...item.browserTests,
    ...(contract ? [`tests/${contract.testName}`] : [])];
}

export async function stageQualityContract(testsRoot, id) {
  const contract = qualityContract(id);
  if (contract) await cp(contract.probe, join(testsRoot, contract.testName));
}
