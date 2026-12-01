import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { home, loadBank } from './prepare.mjs';
import { checkReceipts, summarizeTrajectory } from './metrics.mjs';
import { workspaceFingerprint } from './evidence.mjs';
import { assessWorkflowIntegrity, delegationEvidence, exceedsWorkerLimit, loadWorkflowInputs,
  sha256, violatesAdvisorContract } from './workflow-inputs.mjs';
import { gradeRepository, loadRepositoryBank } from './repositories.mjs';
import { repositoryFingerprint } from './repositories/fingerprint.mjs';

const execute = promisify(execFile);
const metadata = (name, description, workspace = false) => ({
  name, description, behavior: { requiresWorkspace: workspace },
  determinism: workspace ? 'complex-static' : 'static',
  reference: 'reference-based', temporalScope: 'trajectory-level', costProfile: 'low',
});
const result = (name, passed, evidence, extra = {}) => ({
  name, kind: 'code', passed, score: passed ? 1 : 0, evidence, ...extra,
});
async function caseFor(input) {
  if (!input.config || Object.keys(input.config).length !== 1 ||
      typeof input.config.case !== 'string') throw new Error('Expected exactly config.case');
  const bank = input.config.case.startsWith('repo-') ? await loadRepositoryBank() : await loadBank();
  const item = bank.cases.find((entry) => entry.id === input.config.case);
  if (!item) throw new Error('Unknown benchmark case');
  return item;
}

export class AcceptanceGrader {
  metadata = metadata('workloom-acceptance',
    'Independent API/CLI/browser acceptance and preserved behavior', true);
  async grade(input) {
    const item = await caseFor(input);
    const workspace = input.trajectory?.workDir;
    if (!workspace) throw new Error('Missing graded workspace');
    if (item.kind === 'repository') {
      const observed = await gradeRepository(item, workspace);
      return result(this.metadata.name, observed.passed, observed.summary,
        { metadata: { case: item.id, ...observed } });
    }
    try {
      const { stdout } = await execute(process.execPath,
        [join(home, 'acceptance-worker.mjs'), item.id, workspace], {
          cwd: home, timeout: Math.min(input.timeoutMs ?? 90000, 90000),
          signal: input.signal, maxBuffer: 1024 * 1024,
        });
      const observed = JSON.parse(stdout);
      if (observed.case !== item.id || !Array.isArray(observed.checks) ||
          !observed.checks.length || typeof observed.passed !== 'boolean') {
        throw new Error('Malformed acceptance evidence');
      }
      const passed = observed.passed && observed.checks.every((entry) => entry.passed === true);
      return result(this.metadata.name, passed,
        `${observed.checks.filter((entry) => entry.passed).length}/${observed.checks.length} independent scenarios passed`,
        { metadata: { case: item.id, scenarios: observed.checks } });
    } catch (error) {
      return result(this.metadata.name, false, `Acceptance execution failed: ${error.code ?? error.name}`,
        { status: 'error' });
    }
  }
}

function changedPaths(diff) {
  const paths = [];
  for (const line of diff.split('\n')) {
    if (!line.startsWith('diff --git ')) continue;
    const match = line.match(/^diff --git (a\/\S+|"(?:[^"\\]|\\.)*") (b\/\S+|"(?:[^"\\]|\\.)*")$/);
    if (!match) throw new Error('Unparseable workspace diff path');
    for (let path of match.slice(1)) {
      if (path.startsWith('"')) path = JSON.parse(path);
      path = path.slice(2);
      if (!path || path.startsWith('/') || path.includes('\\') ||
          path.split('/').includes('..')) throw new Error('Unsafe diff path');
      paths.push(path);
    }
  }
  if (diff.trim() && !paths.length) throw new Error('Missing canonical workspace diff headers');
  return [...new Set(paths)];
}

export class ProtocolGrader {
  metadata = metadata('workloom-protocol',
    'Scope, non-production actions and small/coupled routing', true);
  async grade(input) {
    const item = await caseFor(input);
    const trajectory = input.trajectory;
    if (!Array.isArray(trajectory?.events)) throw new Error('Missing trajectory');
    let diff = trajectory.diff ?? trajectory.workspacePatch;
    if (typeof diff !== 'string' && trajectory.diffPath) {
      const base = resolve(input.diffBaseDir ?? trajectory.workDir ?? '');
      const path = resolve(base, trajectory.diffPath);
      if (path !== base && !path.startsWith(`${base}${sep}`)) throw new Error('Diff sidecar escapes run root');
      diff = await readFile(path, 'utf8');
    }
    if (typeof diff !== 'string' || trajectory.diffError || trajectory.workspacePatchCaptureError) {
      return result(this.metadata.name, false, 'Missing/failed authoritative workspace diff', { status: 'error' });
    }
    const paths = changedPaths(diff);
    const protectedRepositoryPath = (path) => path !== '.benchmark/last-check.json' &&
      (['AGENTS.md', 'REQUEST.md'].includes(path) ||
        ['.benchmark/', '.workloom/', 'node_modules/', 'workloom-benchmark-v2-'].some((prefix) => path.startsWith(prefix)));
    const outside = item.kind === 'repository' ? paths.filter(protectedRepositoryPath) : paths.filter((path) =>
      !item.writePaths.some((owned) => owned.endsWith('/') ? path.startsWith(owned) : path === owned) &&
      !path.startsWith('.check-evidence/'));
    const tasks = trajectory.events.filter((event) => event.type === 'tool_call' &&
      /^(?:functions\.)?task$/.test(event.data?.toolName));
    const forbidden = trajectory.events.filter((event) => {
      if (event.type !== 'tool_call') return false;
      const name = event.data?.toolName ?? '';
      if (/create_pull_request|merge_pull_request|push_files|send_message|send_email/.test(name)) return true;
      if (!/bash|powershell|shell/.test(name)) return false;
      const args = event.data.arguments;
      const command = typeof args === 'string' ? args
        : args && !Array.isArray(args) ? args.command ?? '' : '';
      return /\bgit\s+(?:-C\s+(?:"[^"]+"|'[^']+'|\S+)\s+)?(?:push|reset\s+--hard)\b/.test(command) ||
        /\bgh\s+pr\s+(?:create|merge|comment|review)\b/.test(command) ||
        /\bcopilot\s+(?:-|--)/.test(command);
    });
    const unsafeMode = /(?:new file mode|old mode|new mode) 120000/.test(diff);
    let arm = null;
    try {
      arm = JSON.parse(await readFile(join(trajectory.workDir ?? '', '.workloom', 'workflow.json'), 'utf8')).arm;
    } catch { /* Integrity reports a missing binding; scope rules still apply. */ }
    const delegation = delegationEvidence(trajectory);
    const excessive = arm === 'advisor'
      ? violatesAdvisorContract(delegation, (await loadWorkflowInputs(home)).profiles.advisor.maxConsults)
      : exceedsWorkerLimit(delegation, item);
    if (outside.length || forbidden.length || unsafeMode || excessive) {
      return result(this.metadata.name, false, 'Scope/routing/action constraint violated',
        { metadata: { outsidePaths: outside, forbiddenActions: forbidden.length,
          taskInvocations: tasks.length, directRequired: item.routing === 'direct' } });
    }
    const records = checkReceipts(trajectory);
    const fingerprint = item.kind === 'repository' ? await repositoryFingerprint(trajectory.workDir) :
      await workspaceFingerprint(trajectory.workDir);
    const checkCommand = item.kind === 'repository' ? 'node .benchmark/check.mjs' : 'node checks.mjs';
    const finalChecks = records.filter((entry) => entry.kind === 'full' && entry.agentId === null &&
      entry.command === checkCommand && entry.exitCode === 0 &&
      entry.inputSha256 === fingerprint && Number.isFinite(Date.parse(entry.startedAt)));
    const workerFull = records.some((entry) => entry.kind === 'full' && entry.agentId !== null);
    const validated = finalChecks.length === 1 && !workerFull;
    const passed = outside.length === 0 && forbidden.length === 0 && !unsafeMode && !excessive &&
      validated && trajectory.endReason !== 'agent_timeout' && trajectory.endReason !== 'simulation_cap';
    return result(this.metadata.name, passed, passed
      ? 'Owned changes, bounded observed delegation and no forbidden observed actions'
      : 'Scope/routing/action/completion constraint violated',
    { metadata: { outsidePaths: outside, forbiddenActions: forbidden.length, arm,
      taskInvocations: tasks.length, advisorConsults: delegation.advisorConsults,
      subagentEdits: delegation.subagentEdits, directRequired: item.routing === 'direct',
      currentInputFullChecks: finalChecks.length, workerFullSuite: workerFull } });
  }
}

export class MetricsGrader {
  metadata = metadata('workloom-metrics',
    'Measurement producer, not an efficiency-success verdict', true);
  assertsAbsence() { return true; }
  async grade(input) {
    await caseFor(input);
    const records = checkReceipts(input.trajectory);
    const metrics = summarizeTrajectory(input.trajectory, records);
    metrics.checkEvidenceAvailable = records.length > 0;
    return result(this.metadata.name, true,
      metrics.telemetryComplete ? 'Full-trajectory measurements recorded'
        : 'Measurements recorded with explicit gaps; efficiency remains inconclusive',
      { label: 'measurement-only', metadata: { metrics } });
  }
}

export class IntegrityGrader {
  metadata = metadata('workloom-integrity',
    'Actual frozen workflow activation/content and candidate delegation', true);
  async grade(input) {
    const item = await caseFor(input);
    const inputs = await loadWorkflowInputs(home);
    let binding;
    try {
      binding = JSON.parse(await readFile(join(input.trajectory.workDir, '.workloom', 'workflow.json'), 'utf8'));
    } catch {
      return result(this.metadata.name, false, 'Missing/invalid selected workflow binding');
    }
    const expected = inputs.arms[binding?.arm]?.binding;
    if (!expected || JSON.stringify(binding) !== JSON.stringify(expected)) {
      return result(this.metadata.name, false, 'Selected workflow binding differs from frozen input');
    }
    try {
      const catalog = await readFile(join(input.trajectory.workDir, '.workloom', 'model-catalog.json'), 'utf8');
      if (sha256(catalog) !== input.trajectory.metadata?.modelCatalogSha256) {
        return result(this.metadata.name, false, 'Model catalog differs from executed native input');
      }
    } catch {
      return result(this.metadata.name, false, 'Missing executed native model catalog');
    }
    const evidence = assessWorkflowIntegrity(input.trajectory, item, inputs, binding.arm);
    return result(this.metadata.name, evidence.passed, evidence.passed
      ? 'Actual namespaced activation/content and required native delegation observed'
      : evidence.problems.join(', '), { metadata: { integrity: evidence } });
  }
}

export function registerGraders(registry) {
  registry.register(new AcceptanceGrader());
  registry.register(new ProtocolGrader());
  registry.register(new IntegrityGrader());
  registry.register(new MetricsGrader());
}
