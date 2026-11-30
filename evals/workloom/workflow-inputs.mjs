import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function textTree(root, prefix = '') {
  const files = [];
  for (const entry of (await readdir(root, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await textTree(join(root, entry.name), path));
    else if (entry.isFile()) files.push({ path,
      bytes: Buffer.from((await readFile(join(root, entry.name), 'utf8')).replace(/\r\n/g, '\n')) });
    else throw new Error('Frozen workflow inputs must be ordinary files/directories');
  }
  return files;
}

export async function loadWorkflowInputs(home) {
  const manifestText = (await readFile(join(home, 'workflows', 'manifest.json'), 'utf8')).replace(/\r\n/g, '\n');
  const manifest = JSON.parse(manifestText);
  if (manifest.version !== 2 || manifest.requestVersion !== 2 ||
      manifest.transformationVersion !== 1) throw new Error('Unsupported workflow input version');
  const arms = {};
  for (const [arm, side] of [['direct', 'baseline'], ['auto', 'candidate']]) {
    const snapshot = manifest[side];
    const roles = arm === 'direct' ? ['implement', 'test-plan'] : ['implement', 'test-plan', 'swarm'];
    if (JSON.stringify(snapshot?.skills) !== JSON.stringify(roles) ||
        !/^[a-f0-9]{40}$/.test(snapshot.revision)) throw new Error('Invalid frozen workflow manifest');
    const files = await textTree(join(home, 'workflows', side));
    const hash = createHash('sha256');
    for (const file of files) hash.update(file.path).update('\0').update(file.bytes);
    if (hash.digest('hex') !== snapshot.sourceTreeSha256) throw new Error('Frozen workflow source hash mismatch');
    const names = Object.fromEntries(roles.map((role) => [role,
      `workloom-benchmark-v2-${arm}-${role}-${snapshot.sourceTreeSha256.slice(0, 12)}`]));
    const skills = {};
    for (const role of roles) {
      const transformed = files.filter((file) => file.path.startsWith(`/${role}/`)).map((file) => {
        let content = file.bytes.toString('utf8').replace(/\r\n/g, '\n');
        if (file.path.endsWith('/SKILL.md')) {
          if (!content.startsWith(`---\nname: ${role}\n`)) throw new Error('Unexpected frozen skill identity');
          content = content.replace(`name: ${role}\n`, `name: ${names[role]}\n`);
        }
        if (file.path.endsWith('.md')) {
          for (const sibling of roles) content = content.replaceAll(`../${sibling}/`, `../${names[sibling]}/`);
        }
        return { path: file.path.slice(role.length + 2), content };
      });
      const content = transformed.find((file) => file.path === 'SKILL.md')?.content;
      if (!content) throw new Error('Missing frozen entry skill');
      skills[role] = { name: names[role], content, contentSha256: sha256(content), files: transformed };
    }
    arms[arm] = { skills };
  }
  const workflowSetSha256 = sha256(JSON.stringify({
    manifestSha256: sha256(manifestText),
    arms: Object.fromEntries(Object.entries(arms).map(([arm, { skills }]) => [arm,
      Object.fromEntries(Object.entries(skills).map(([role, skill]) => [role,
        { name: skill.name, files: skill.files.map((file) => [file.path, sha256(file.content)]) }]))])),
  }));
  for (const [arm, value] of Object.entries(arms)) value.binding = {
    version: 2, arm, workflowSetSha256, entrySkill: value.skills.implement.name,
    skills: Object.fromEntries(Object.entries(value.skills).map(([role, skill]) =>
      [role, { name: skill.name, contentSha256: skill.contentSha256 }])),
  };
  return { manifest, workflowSetSha256, arms };
}

export const isTaskCall = (event) => event.type === 'tool_call' &&
  /^(?:functions\.)?task$/.test(event.data?.toolName ?? '');

export function delegationEvidence(trajectory) {
  const events = trajectory.events ?? [];
  const calls = events.filter(isTaskCall);
  const controllerCalls = calls.filter((event) => event.agentId == null && !event.data.simulated);
  const successful = controllerCalls.filter((call) => events.some((event) =>
    event.type === 'tool_result' && event.agentId == null &&
    event.data?.toolCallId === call.data.toolCallId && event.data?.success === true));
  const workers = new Set(events.filter((event) => typeof event.agentId === 'string' &&
    event.agentId.trim() && ['assistant_message', 'tool_call', 'token_usage'].includes(event.type))
    .map((event) => event.agentId));
  return { taskInvocations: calls.length, successfulControllerTasks: successful.length,
    observedWorkers: workers.size, nestedDelegation: calls.some((event) => event.agentId != null),
    simulatedDelegation: calls.some((event) => event.data.simulated === true) };
}

export function assessWorkflowIntegrity(trajectory, item, inputs, arm) {
  const problems = [];
  const selected = inputs?.arms?.[arm];
  const tags = trajectory?.stimulus?.tags;
  if (!selected || item.version !== 2 || tags?.request_version !== '2' ||
      tags?.workflow_set_sha !== inputs?.workflowSetSha256) problems.push('missing-or-stale-treatment-binding');
  const activations = trajectory?.events?.filter((event) => event.type === 'skill_activation') ?? [];
  const skills = Object.values(selected?.skills ?? {});
  const normalized = (path) => typeof path === 'string' ? path.replaceAll('\\', '/').replace(/\/$/, '') : '';
  for (const event of activations) {
    const skill = skills.find((entry) => entry.name === event.data?.name);
    const expectedPath = `${normalized(trajectory.workDir)}/${skill?.name}/SKILL.md`;
    if (!skill || event.data?.pluginName || typeof event.data?.content !== 'string' ||
        sha256(event.data.content) !== skill.contentSha256 ||
        normalized(event.data.path) !== expectedPath) problems.push('unexpected-or-mismatched-activation');
  }
  if (!activations.some((event) => event.agentId == null &&
      event.data?.name === selected?.skills.implement.name)) problems.push('missing-controller-entry-activation');
  const delegation = delegationEvidence(trajectory ?? {});
  const required = arm === 'auto' && item.routing === 'adaptive' && item.units > 1;
  if (required && (!activations.some((event) => event.agentId == null &&
      event.data?.name === selected?.skills.swarm?.name) ||
      !delegation.successfulControllerTasks || !delegation.observedWorkers)) {
    problems.push('missing-candidate-delegation');
  }
  if (delegation.nestedDelegation || delegation.simulatedDelegation ||
      (arm === 'direct' || item.routing === 'direct') && (delegation.taskInvocations || delegation.observedWorkers)) {
    problems.push('invalid-control-routing');
  }
  return { passed: problems.length === 0, arm, problems: [...new Set(problems)],
    workflowSetSha256: inputs?.workflowSetSha256, delegationRequired: required, ...delegation };
}
