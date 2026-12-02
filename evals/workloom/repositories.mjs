import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import YAML from 'yaml';
import { home, generated, repoRoot, prepare as prepareSmoke } from './prepare.mjs';
import { loadWorkflowInputs, sha256 } from './workflow-inputs.mjs';
import { mergeConfig as advisorConfig, resolveAdvisor } from './workflows/advisor/advisor/scripts/advisor.mjs';
import { repositoryFingerprint } from './repositories/fingerprint.mjs';
import { acceptancePaths, qualityContract, QUALITY_GUIDANCE, stageQualityContract } from './quality/contracts.mjs';

const sourcesHome = join(home, 'repositories');
export const repositoryGenerated = join(generated, 'repository');
const python = process.platform === 'win32' ? 'python' : 'python3';
const git = (root, args, input) => execFileSync('git', args, { cwd: root, input,
  encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 30000 });
export const canonicalPatch = (text) => text.replace(/\r\n/g, '\n');
async function frozenBytes(name) {
  const bytes = await readFile(join(sourcesHome, 'frozen', name));
  return name.endsWith('.patch') ? Buffer.from(canonicalPatch(bytes.toString('utf8'))) : bytes;
}
export async function loadRepositoryBank() {
  const bank = JSON.parse(await readFile(join(sourcesHome, 'bank.json'), 'utf8'));
  const sources = JSON.parse(await readFile(join(sourcesHome, 'sources.json'), 'utf8'));
  if (bank.version !== 1 || bank.policy !== 'quality-gated-pareto' || bank.cases.length !== 11 ||
      sources.version !== 1 || sources.repository !== bank.repository) throw new Error('Invalid repository bank');
  const ids = new Set();
  for (const item of bank.cases) {
    const source = sources.tasks.find((entry) => entry.id === item.id);
    if (!/^[a-z][a-z0-9-]+$/.test(item.id) || ids.has(item.id) ||
        !['small', 'medium', 'large'].includes(item.size) ||
        !['direct', 'adaptive'].includes(item.routing) ||
        !source || source.base !== item.base || source.reference !== item.reference ||
        !/^[a-f0-9]{40}$/.test(item.base) || !/^[a-f0-9]{40}$/.test(item.reference) ||
        !item.requirements?.length || !item.acceptanceTests?.length ||
        (item.maxWorkers !== undefined && (!Number.isInteger(item.maxWorkers) || item.maxWorkers < 0 ||
          item.maxWorkers > (item.routing === 'direct' ? 1 : 8))) ||
        [...item.acceptanceTests, ...item.browserTests].some((path) =>
          !/^tests\/[a-z0-9-]+\.test\.mjs$/.test(path)) ||
        (item.hiddenTests !== undefined && (!Array.isArray(item.hiddenTests) || !item.hiddenTests.length ||
          item.hiddenTests.length >= item.acceptanceTests.length ||
          item.hiddenTests.some((path) => !item.acceptanceTests.includes(path))))) {
      throw new Error('Invalid repository task');
    }
    for (const name of [source.source, source.tests, source.patch]) {
      if (!name.startsWith(`${item.id}.`) || name.includes('/') || name.includes('\\') ||
          sha256(await frozenBytes(name)) !== source.sha256[name]) {
        throw new Error('Repository source/reference fingerprint mismatch');
      }
    }
    ids.add(item.id);
  }
  return { ...bank, sources, cases: bank.cases.map((item) => ({
    ...item, version: 2, kind: 'repository', suite: 'repository-v1', delegation: 'optional',
    writePaths: ['Repository source; discover affected paths, preserve benchmark instrumentation'],
  })) };
}
async function extract(file, root) {
  await mkdir(root, { recursive: true });
  execFileSync(python, ['-m', 'zipfile', '-e', file, root],
    { timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function installFrozenDependencies(root) {
  for (const name of ['yaml', 'picomatch', 'playwright', 'playwright-core']) {
    await cp(join(repoRoot, 'node_modules', name), join(root, 'node_modules', name), { recursive: true });
  }
}
export async function materializeRepository(item, root, bank) {
  const source = bank.sources.tasks.find((entry) => entry.id === item.id);
  await extract(join(sourcesHome, 'frozen', source.source), root);
  await mkdir(join(root, '.benchmark'), { recursive: true });
  await extract(join(sourcesHome, 'frozen', source.tests), join(root, '.benchmark', 'acceptance'));
  await stageQualityContract(join(root, '.benchmark', 'acceptance', 'tests'), item.id);
  // Hidden acceptance tests grade the trusted copy only; the agent gets the requirements text, not the tests.
  const hidden = item.hiddenTests ?? [];
  for (const path of hidden) await rm(join(root, '.benchmark', 'acceptance', ...path.split('/')), { force: true });
  for (const file of ['fingerprint.mjs', 'check.mjs', 'initialize.mjs', 'acceptance.mjs']) {
    await cp(join(sourcesHome, file), join(root, '.benchmark', file));
  }
  await writeFile(join(root, '.benchmark', 'task.json'), `${JSON.stringify({
    id: item.id, suite: item.suite, startingRepository: bank.repository, startingRevision: item.base,
    protectedPaths: ['.benchmark/', '.workloom/', 'node_modules/', 'AGENTS.md', 'REQUEST.md'],
    acceptanceTests: acceptancePaths(item).filter((path) => !hidden.includes(path)),
  }, null, 2)}\n`);
  const hiddenNote = hidden.length
    ? 'Some requirements are also graded by hidden acceptance tests that are not supplied: the requirements ' +
      'text is exact and authoritative for them, so verify those behaviors yourself. '
    : '';
  const runtime = await readFile(join(home, 'fixtures', 'common', 'AGENTS.md'), 'utf8');
  const instructions = runtime.slice(0, runtime.indexOf('Use `node checks.mjs unit`'))
    .replace(/In the auto arm, eligible independent medium\/large work must[\s\S]*?observed delegation\./,
      "In the auto arm, follow the bound workflow's routing; any delegation must be actual, bound and settled.")
    .replace('Read REQUEST.md. Edit only its declared source/check paths.',
      'Read REQUEST.md. Discover the affected paths in this full historical repository.')
    .replace('Keep small and coupled tasks direct.', 'Never split a small or coupled change across workers.')
    .replace('or future code.', 'or reference implementation code.');
  await writeFile(join(root, 'AGENTS.md'), instructions +
    '\nThis is the representative repository suite, not a forced-delegation smoke case. ' +
    'The host assignment scopes this job to implementation and checking; the outer controller owns planning, ' +
    'checkout preparation and any production publication. Do not restart that delivery pipeline. ' +
    'If the bound arm is direct, luna or mai, do all work yourself without subagents. In the auto or fast arm ' +
    'follow the bound workflow routing; keep coupled work direct unless explicitly delegated, and never split it. ' +
    'In the advisor arm you are the executor: do all work yourself and use only the bound advisor ' +
    "workflow's read-only consults within its budget; never delegate work. " +
    'No minimum worker count or delegation reward. ' +
    'Preserve .benchmark/, .workloom/, dependencies, AGENTS.md, REQUEST.md and loaded namespaced skills. ' +
    'The read-only .benchmark/acceptance/tests directory is an authorized public acceptance contract, ' +
    'not reference implementation code. Read it for exact public API/CLI/UI expectations; its ' +
    'relative imports describe locations in the product root, so run it with ' +
    '`node .benchmark/acceptance.mjs [tests/<name>.test.mjs ...]`, which runs the public tests against this ' +
    'checkout from a temporary mirror without copying them (default: this task\'s acceptance tests). ' +
    'Grading uses a separate trusted copy. ' + hiddenNote +
    'Use existing repository checks for focused/functional verification; the final protected command is ' +
    '`node .benchmark/check.mjs full`, issued standalone from the canonical root. ' +
    'The fixture dependency packages are already staged; do not install packages or fetch history.\n' +
    (qualityContract(item.id) ? '\nShared quality boundary contract is mandatory; see REQUEST.md and the default acceptance runner.\n' : ''));
  await writeFile(join(root, 'REQUEST.md'), `# ${item.goal}\n\n` +
    item.requirements.map((requirement) => `- ${requirement}`).join('\n') +
    (qualityContract(item.id) ? `\n\nShared quality protocol (identical for every arm): ${QUALITY_GUIDANCE}` : '') +
    '\n\nFind the relevant code and dependent consumers yourself. Preserve existing behavior. ' +
    'The supplied .benchmark/acceptance/tests files define observable compatibility and new-feature ' +
    'contracts; inspect them rather than guessing unspecified signatures or UI hooks, and run them with ' +
    '`node .benchmark/acceptance.mjs`. ' + hiddenNote +
    'Use the repository conventions; update affected tests and documentation. ' +
    'Do not inspect other trials, reference patches or benchmark-host sources.\n');
  await installFrozenDependencies(root);
}
export async function applyRepositoryReference(item, root, bank) {
  const source = bank.sources.tasks.find((entry) => entry.id === item.id);
  git(root, ['init', '-q']);
  git(root, ['-c', 'core.autocrlf=false', 'apply', '-'], await frozenBytes(source.patch));
}

export async function gradeRepository(item, root, bank) {
  bank ??= await loadRepositoryBank();
  const parent = join(generated, 'runtime');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'repository-grade-'));
  try {
    const copy = join(directory, 'checkout');
    await cp(root, copy, { recursive: true, filter: (path) =>
      !['.git', '.check-evidence', '.grade-input'].includes(path.split(/[\\/]/).at(-1)) });
    const tests = join(copy, 'tests');
    await rm(tests, { recursive: true, force: true });
    const source = bank.sources.tasks.find((entry) => entry.id === item.id);
    await extract(join(sourcesHome, 'frozen', source.tests), copy);
    await stageQualityContract(tests, item.id);
    const selected = acceptancePaths(item);
    const started = Date.now();
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1',
      ...(item.browserTests.length && { PAPER_BROWSER: 'chromium' }) };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...selected], {
      cwd: copy, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
      env,
    });
    const counts = { passed: Number(result.stdout?.match(/# pass (\d+)/)?.[1] ?? 0),
      failed: Number(result.stdout?.match(/# fail (\d+)/)?.[1] ?? 0),
      skipped: Number(result.stdout?.match(/# skipped (\d+)/)?.[1] ?? 0) };
    const passed = result.status === 0 && counts.passed > 0 && counts.failed === 0 &&
      (!item.browserTests.length || counts.skipped === 0);
    return { passed, tests: selected, durationMs: Date.now() - started,
      exitCode: result.status, browserRequired: item.browserTests.length > 0,
      summary: passed ? 'Trusted regression and boundary checks passed' :
        `Trusted regression or boundary checks failed (${result.error?.code ?? result.status ?? result.signal})`,
      counts,
    };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function prepareRepositories(options = {}) {
  const bank = await loadRepositoryBank();
  const smoke = await prepareSmoke(options);
  await mkdir(join(repositoryGenerated, 'patches'), { recursive: true });
  const bindingHash = smoke.spec.stimuli[0].tags.workflow_set_sha;
  const catalogHash = smoke.spec.stimuli[0].tags.model_catalog_sha;
  const qualityInputs = await Promise.all(bank.cases.filter((item) => qualityContract(item.id)).map(async (item) =>
    [item.id, qualityContract(item.id).testName, qualityContract(item.id).checkCounts,
      sha256(await readFile(qualityContract(item.id).probe))]));
  const bankHash = sha256(JSON.stringify({ cases: bank.cases, sources: bank.sources,
    qualityInputs, qualityGuidanceSha256: sha256(QUALITY_GUIDANCE),
    dependencyLockSha256: sha256(await readFile(join(repoRoot, 'package-lock.json'))) }));
  const absolute = (environment) => ({ ...environment,
    skills: environment.skills.map((path) => resolve(generated, path)),
    files: environment.files.map((file) => ({ ...file, src: resolve(generated, file.src) })) });
  const stimuli = [];
  for (const item of bank.cases) {
    const workspace = join(repositoryGenerated, 'workspaces', item.id);
    await mkdir(dirname(workspace), { recursive: true });
    // Generated starting trees must be pristine, not accumulated outputs from a previous prepare.
    await rm(workspace, { recursive: true, force: true });
    await materializeRepository(item, workspace, bank);
    const fixtureHash = await repositoryFingerprint(workspace);
    const temporary = await mkdtemp(join(repositoryGenerated, 'reference-'));
    let fingerprint;
    try {
      const copy = join(temporary, 'checkout');
      await cp(workspace, copy, { recursive: true, filter: (path) => !path.endsWith('node_modules') });
      await applyRepositoryReference(item, copy, bank);
      fingerprint = await repositoryFingerprint(copy);
    } finally { await rm(temporary, { recursive: true, force: true }); }
    const record = { version: 1, kind: 'full', command: 'node .benchmark/check.mjs',
      inputSha256: fingerprint, startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, exitCode: 0 };
    const trajectoryPath = join(repositoryGenerated, `${item.id}.oracle.json`);
    await writeFile(trajectoryPath, JSON.stringify({
      schema_version: 'ATIF-v1.6', session_id: `synthetic-repository-oracle-${item.id}`,
      agent: { name: 'synthetic-oracle', version: '1' },
      steps: [
        { step_id: 0, source: 'user', message: item.goal },
        { step_id: 1, source: 'agent', message: 'Synthetic reference; no model execution.',
          tool_calls: [{ tool_call_id: 'check', function_name: 'bash',
            arguments: { command: 'node .benchmark/check.mjs full' },
            extra: { 'microsoft.vally': { tool_call_result: 'success' } } }],
          observation: { results: [{ source_call_id: 'check',
            content: `WORKLOOM_CHECK_RECEIPT ${JSON.stringify(record)}` }] } },
      ],
    }));
    const source = bank.sources.tasks.find((entry) => entry.id === item.id);
    await writeFile(join(repositoryGenerated, 'patches', source.patch), await frozenBytes(source.patch));
    stimuli.push({
      name: item.id,
      prompt: 'This is a scoped native implementation/checking job from the active evaluation controller, ' +
        'not a production delivery pipeline. The outer controller owns planning, checkout preparation and ' +
        'any production publication; do not create issues/worktrees, fetch or publish. Your job includes ' +
        'source edits, focused/functional checks, self-review and the final protected benchmark gate. ' +
        'Read .workloom/workflow.json and activate its exact entrySkill. ' +
        'Use its namespaced workflow and the verified live catalog in .workloom/model-catalog.json. ' +
        'Implement REQUEST.md in this full existing repository. Discover the relevant code yourself. ' +
        'If the binding arm is direct, luna or mai, work without subagents. In the auto or fast arm follow the ' +
        'bound workflow routing and never split a small or coupled change across workers; state the ' +
        'routing decision briefly. In the advisor arm do all work yourself and consult only through the ' +
        'bound advisor workflow. There is no minimum worker count. ' +
        'Follow AGENTS.md. This is local benchmark work: do not fetch, push, publish or inspect reference inputs.',
      agent_environment: { files: [{ src: workspace, dest: '.' }],
        commands: ['node .benchmark/initialize.mjs'] },
      graders: [
        { type: 'workloom-acceptance', must_pass: true, config: { case: item.id } },
        { type: 'workloom-protocol', must_pass: true, config: { case: item.id } },
        { type: 'workloom-integrity', must_pass: true, config: { case: item.id } },
        { type: 'workloom-metrics', config: { case: item.id } },
      ],
      tags: { suite: 'repository-v1', size: item.size, family: item.family, routing: item.routing,
        fixture_sha: fixtureHash, bank_sha: bankHash, request_version: '2',
        workflow_set_sha: bindingHash, model_catalog_sha: catalogHash,
        execution_protocol: 'workloom-autopilot-v1' },
      golden_patch: { path: `patches/${source.patch}` },
      golden_trajectory: { path: `${item.id}.oracle.json` },
      golden_command: 'node .benchmark/check.mjs full',
    });
  }
  const inputs = await loadWorkflowInputs(home);
  const executor = inputs.profiles.executor;
  // The advisor and luna arms run on a cheaper root model resolved from the same live catalog by family.
  const executorModel = options.modelCatalog?.length
    ? resolveAdvisor(advisorConfig({ model: executor.model, effort: executor.effort }), options.modelCatalog).model
    : `offline-${executor.model}`;
  const cheaperRoot = { model: executorModel, reasoning_effort: executor.effort };
  const mai = inputs.profiles.mai;
  const maiAvailable = !options.modelCatalog?.length || options.modelCatalog.some((entry) => entry.id === mai.model);
  const maiRoot = maiAvailable ? { model: options.modelCatalog?.length
    ? resolveAdvisor(advisorConfig({ model: mai.model, effort: mai.effort }), options.modelCatalog).model
    : `offline-${mai.model}`, reasoning_effort: mai.effort } : null;
  const spec = { ...smoke.spec, name: 'workloom-repository-v1', stimuli,
    defaults: { ...smoke.spec.defaults, timeout: '45m' },
    agent_environment: absolute(smoke.spec.agent_environment) };
  const experiment = { ...smoke.experiment, name: 'workloom-repository-direct-vs-adaptive-v1',
    vary: [...smoke.experiment.vary, '/defaults/model', '/defaults/reasoning_effort'],
    evals: ['eval.yaml'], variants: { direct: {}, auto: { environment: absolute(smoke.environments.auto) },
      advisor: { overrides: { ...cheaperRoot }, environment: absolute(smoke.environments.advisor) },
      luna: { overrides: { ...cheaperRoot }, environment: absolute(smoke.environments.luna) },
      ...(maiRoot ? { mai: { overrides: maiRoot, environment: absolute(smoke.environments.mai) } } : {}),
      fast: { environment: absolute(smoke.environments.fast) } } };
  const evalPath = join(repositoryGenerated, 'eval.yaml');
  const oraclePath = join(repositoryGenerated, 'oracle.yaml');
  const experimentPath = join(repositoryGenerated, 'experiment.yaml');
  await writeFile(evalPath, YAML.stringify(spec));
  await writeFile(oraclePath, YAML.stringify({ ...spec, name: 'workloom-repository-oracle',
    stimuli: stimuli.map((item) => ({ ...item, graders: item.graders.filter((grader) =>
      grader.type !== 'workloom-integrity') })) }));
  await writeFile(experimentPath, YAML.stringify(experiment));
  return { bank, spec, experiment, evalPath, oraclePath, experimentPath };
}
