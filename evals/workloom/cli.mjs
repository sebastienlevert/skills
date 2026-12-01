import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { prepare, repoRoot, home, generated, loadBank } from './prepare.mjs';
import { compareRecords } from './metrics.mjs';
import { loadWorkflowInputs } from './workflow-inputs.mjs';
import { loadRepositoryBank, prepareRepositories } from './repositories.mjs';

const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve('@microsoft/vally-cli/package.json')), 'dist', 'index.js');
const [action, ...rest] = process.argv.slice(2);
const args = [...rest];
const suiteIndex = args.indexOf('--suite');
const suite = suiteIndex === -1 ? 'repository' : args.splice(suiteIndex, 2)[1];
if (!['repository', 'smoke'].includes(suite)) throw new Error('Expected --suite repository or smoke');
const run = (command) => {
  const result = spawnSync(process.execPath,
    [bin, ...command, '--grader-plugin', join(home, 'graders.mjs')],
    { cwd: repoRoot, stdio: 'inherit', timeout: 600000,
      env: { ...process.env, EVALUATE_USE_HOST_COPILOT_HOME: '0',
        TEMP: join(generated, 'runtime'), TMP: join(generated, 'runtime'),
        TMPDIR: join(generated, 'runtime') } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
};

async function resultFiles(path, depth = 0) {
  if (depth > 5) return [];
  if (path.endsWith('.jsonl')) return [path];
  const entries = await readdir(path, { withFileTypes: true });
  const direct = entries.find((entry) => entry.name === 'results.jsonl' && entry.isFile());
  if (direct) return [join(path, direct.name)];
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error('Result links are not supported');
    const child = join(path, entry.name);
    if (entry.isDirectory()) files.push(...await resultFiles(child, depth + 1));
    else if (entry.name === 'results.jsonl') files.push(child);
  }
  return files;
}

try {
  if (['lint', 'oracle', 'plan', 'prepare'].includes(action)) {
    if (args.length) throw new Error('Offline commands accept no execution overrides');
    const definitions = suite === 'repository' ? await prepareRepositories() : await prepare();
    await mkdir(join(generated, 'runtime'), { recursive: true });
    if (action === 'lint') run(['lint', '--eval-spec', definitions.evalPath]);
    if (action === 'oracle') {
      run(['oracle', '--eval-spec', definitions.oraclePath]);
      if (!process.exitCode) run(['oracle', '--eval-spec', definitions.oraclePath, '--no-golden-input']);
    }
    if (action === 'plan') {
      run(['experiment', 'run', definitions.experimentPath, '--dry-run']);
    }
    if (action === 'prepare') {
      console.log(JSON.stringify({ cases: definitions.bank.cases.length,
        evalPath: definitions.evalPath, liveTrialBudgetAiCredits: 0 }));
    }
  } else if (action === 'report') {
    const treatmentIndex = args.indexOf('--treatment');
    const treatment = treatmentIndex === -1 ? 'auto' : args.splice(treatmentIndex, 2)[1];
    if (!args[0] || args.length > 2) {
      throw new Error('Usage: eval:report <results-dir|jsonl> [minimum-pairs] [--treatment auto|advisor|luna]');
    }
    const records = [];
    for (const file of await resultFiles(resolve(args[0]))) {
      for (const line of (await readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean)) {
        records.push(JSON.parse(line));
      }
    }
    const report = compareRecords(records, suite === 'repository' ? await loadRepositoryBank() : await loadBank(),
      Number(args[1] ?? 3),
      await loadWorkflowInputs(home), { treatment });
    console.log(JSON.stringify(report, null, 2));
    if (report.verdict !== 'pareto-improvement') process.exitCode = 1;
  } else {
    throw new Error('Only prepare/lint/oracle/plan/report are enabled. Paid eval/compare execution requires a separately approved resource ceiling.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
