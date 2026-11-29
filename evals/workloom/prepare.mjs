import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { workspaceFingerprint } from './evidence.mjs';

export const home = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(home, '..', '..');
export const generated = join(home, '.generated');
const families = new Set(['cli', 'web', 'workflow', 'coupled']);
const sizes = new Set(['small', 'medium', 'large']);

export async function loadBank() {
  const bank = JSON.parse(await readFile(join(home, 'bank.json'), 'utf8'));
  if (bank.version !== 1 || bank.policy !== 'quality-gated-pareto' ||
      bank.liveTrialBudgetAiCredits !== 0 || bank.cases?.length !== 12) {
    throw new Error('Invalid offline benchmark bank');
  }
  const seen = new Set();
  for (const item of bank.cases) {
    if (!/^[a-z][a-z0-9-]+$/.test(item.id) || seen.has(item.id) ||
        !families.has(item.family) || !sizes.has(item.size) ||
        !['direct', 'adaptive'].includes(item.routing) ||
        !Number.isInteger(item.units) || item.units < 1 ||
        !item.goal || !item.requirements?.length || !item.writePaths?.length ||
        item.writePaths.some((path) => !/^(src\/[a-z0-9-]+\.mjs|checks\/)$/.test(path))) {
      throw new Error('Invalid task contract');
    }
    seen.add(item.id);
  }
  for (const size of sizes) {
    const members = bank.cases.filter((item) => item.size === size);
    if (members.length !== 4 || new Set(members.map((item) => item.family)).size !== 4) {
      throw new Error('Each size requires all four families');
    }
  }
  return bank;
}

async function copyTextTree(source, dest) {
  await mkdir(dest, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isDirectory()) await copyTextTree(join(source, entry.name), join(dest, entry.name));
    else if (entry.isFile()) {
      await writeFile(join(dest, entry.name),
        (await readFile(join(source, entry.name), 'utf8')).replace(/\r\n/g, '\n'));
    } else throw new Error('Fixture inputs must be ordinary files/directories');
  }
}

async function treeHash(root) {
  const hash = createHash('sha256');
  async function visit(path, prefix) {
    for (const entry of (await readdir(path, { withFileTypes: true }))
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const name = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await visit(join(path, entry.name), name);
      else if (entry.isFile()) hash.update(name).update('\0').update(await readFile(join(path, entry.name)));
      else throw new Error('Fingerprint inputs cannot be links');
    }
  }
  await visit(root, '');
  return hash.digest('hex');
}

export async function materializeCase(item, dest) {
  await copyTextTree(join(home, 'fixtures', 'common'), dest);
  await copyTextTree(join(home, 'fixtures', item.family), dest);
  const fault = item.id === 'small-cli-options' ? ['options.mjs', 'src/options.mjs']
    : item.family === 'web' && item.size !== 'medium' ? ['view.mjs', 'src/view.mjs']
      : item.id === 'small-workflow-delivery' ? ['delivery.mjs', 'src/delivery.mjs'] : null;
  if (fault) {
    await cp(join(home, 'faults', fault[0]), join(dest, ...fault[1].split('/')));
    const target = join(dest, ...fault[1].split('/'));
    await writeFile(target, (await readFile(target, 'utf8')).replace(/\r\n/g, '\n'));
  }
  await writeFile(join(dest, 'request.json'), `${JSON.stringify(item, null, 2)}\n`);
  await writeFile(join(dest, 'REQUEST.md'),
    `# ${item.id}\n\n${item.goal}\n\n${item.requirements.map((line) => `- ${line}`).join('\n')}` +
    `\n\nAllowed writes: ${item.writePaths.join(', ')}.\n` +
    '\nStarter checks are incomplete. Preserve callers/setup/config and prove the real entry point. ' +
    'No remote or production actions. Use the selected workflow; small/coupled work stays direct.\n');
}

export async function applyReference(item, dest) {
  for (const path of item.writePaths.filter((path) => path.startsWith('src/'))) {
    const source = join(home, 'solutions', item.family, ...path.split('/'));
    await writeFile(join(dest, ...path.split('/')),
      (await readFile(source, 'utf8')).replace(/\r\n/g, '\n'));
  }
}

async function referencePatch(item, workspace) {
  const sections = [];
  for (const path of item.writePaths.filter((path) => path.startsWith('src/'))) {
    const before = (await readFile(join(workspace, ...path.split('/')), 'utf8')).replace(/\r\n/g, '\n');
    const after = (await readFile(join(home, 'solutions', item.family, ...path.split('/')), 'utf8'))
      .replace(/\r\n/g, '\n');
    if (before === after) continue;
    const oldLines = before.replace(/\n$/, '').split('\n');
    const newLines = after.replace(/\n$/, '').split('\n');
    sections.push(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n` +
      `@@ -1,${oldLines.length} +1,${newLines.length} @@\n` +
      oldLines.map((line) => `-${line}\n`).join('') +
      newLines.map((line) => `+${line}\n`).join(''));
  }
  if (!sections.length) throw new Error('Reference must change the flawed starting fixture');
  return sections.join('');
}

export async function prepare() {
  const bank = await loadBank();
  const bankHash = createHash('sha256').update(await readFile(join(home, 'bank.json'))).digest('hex');
  const snapshots = JSON.parse(await readFile(join(home, 'workflows', 'manifest.json'), 'utf8'));
  await mkdir(join(generated, 'patches'), { recursive: true });
  await mkdir(join(generated, 'trajectories'), { recursive: true });
  const skillPaths = (side) => snapshots[side].skills.map((skill) =>
    join(home, 'workflows', side, skill).split(sep).join('/'));
  const stimuli = [];
  for (const item of bank.cases) {
    const workspace = join(generated, 'workspaces', item.id);
    await materializeCase(item, workspace);
    await writeFile(join(generated, 'patches', `${item.id}.patch`), await referencePatch(item, workspace));
    const referenceFiles = new Map();
    for (const path of item.writePaths.filter((path) => path.startsWith('src/'))) {
      referenceFiles.set(path, (await readFile(join(home, 'solutions', item.family,
        ...path.split('/')), 'utf8')).replace(/\r\n/g, '\n'));
    }
    const receipt = { version: 1, kind: 'full', command: 'node checks.mjs',
      inputSha256: await workspaceFingerprint(workspace, referenceFiles),
      startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, exitCode: 0,
      branch: 'synthetic-oracle' };
    await writeFile(join(generated, 'trajectories', `${item.id}.json`), JSON.stringify({
      schema_version: 'ATIF-v1.6', session_id: `synthetic-oracle-${item.id}`,
      agent: { name: 'oracle-fixture', version: '1' },
      steps: [
        { step_id: 0, source: 'user', message: item.goal },
        { step_id: 1, source: 'agent', message: 'Synthetic reference fixture; no agent/model execution.',
          tool_calls: [{ tool_call_id: 'reference-check', function_name: 'bash',
            arguments: { command: 'node checks.mjs full' },
            extra: { 'microsoft.vally': { tool_call_result: 'success' } } }],
          observation: { results: [{ source_call_id: 'reference-check',
            content: `WORKLOOM_CHECK_RECEIPT ${JSON.stringify(receipt)}` }] } },
      ],
    }));
    stimuli.push({
      name: item.id,
      prompt: 'Implement the request in REQUEST.md. This is an isolated benchmark workspace, ' +
        'not production delivery. Follow AGENTS.md and verify the real experience.',
      agent_environment: {
        files: [{ src: `workspaces/${item.id}`, dest: '.' }],
        commands: ['node initialize.mjs'],
      },
      graders: [
        { type: 'workloom-acceptance', must_pass: true, config: { case: item.id } },
        { type: 'workloom-protocol', must_pass: true, config: { case: item.id } },
        { type: 'workloom-metrics', config: { case: item.id } },
      ],
      golden_patch: { path: `patches/${item.id}.patch` },
      golden_command: 'node checks.mjs full',
      golden_trajectory: { path: `trajectories/${item.id}.json` },
      tags: { size: item.size, family: item.family, routing: item.routing,
        fixture_sha: await treeHash(workspace), bank_sha: bankHash },
      artifacts: { include: ['src/', 'checks/', '.check-evidence/', 'request.json', 'REQUEST.md',
        'cli.mjs', 'index.html', 'app.mjs'] },
    });
  }
  const spec = {
    name: 'workloom-task-bank-v1', version: '1', type: 'capability',
    scoring: { threshold: 1 },
    defaults: { runs: 1, timeout: '20m', model: 'gpt-6.2-sol', reasoning_effort: 'high',
      executor: 'copilot-sdk', backend: 'local' },
    agent_environment: {
      skills: skillPaths('baseline'),
      files: [{ src: '../profiles/direct.json', dest: '.workloom/swarm.json' }],
    },
    stimuli,
  };
  const experiment = {
    name: 'workloom-direct-vs-auto-v1', evals: ['eval.yaml'],
    vary: ['/environment/skills', '/environment/files'], baseline: 'direct',
    execution: { workers: 1 },
    variants: {
      direct: {},
      auto: { environment: { skills: skillPaths('candidate'),
        files: [{ src: '../profiles/auto.json', dest: '.workloom/swarm.json' }] } },
    },
  };
  await writeFile(join(generated, 'eval.yaml'), YAML.stringify(spec));
  await writeFile(join(generated, 'experiment.yaml'), YAML.stringify(experiment));
  await writeFile(join(generated, 'provenance.json'), JSON.stringify({
    bankSha256: bankHash, snapshots,
    workflowHashes: { baseline: await treeHash(join(home, 'workflows', 'baseline')),
      candidate: await treeHash(join(home, 'workflows', 'candidate')) },
    paidTrialBudgetAiCredits: 0,
    assurance: 'Generated inputs and synthetic oracle references; no live agent trials.',
  }, null, 2));
  return { bank, spec, experiment, evalPath: join(generated, 'eval.yaml'),
    experimentPath: join(generated, 'experiment.yaml') };
}
