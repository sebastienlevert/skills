import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateMarketplace } from '../scripts/validate-marketplace.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'workloom-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const path of [
    'plugin.json',
    'agency.json',
    '.github',
    '.claude-plugin',
    '.codex-plugin',
    '.agents',
    'skills',
    'README.md',
  ]) {
    cpSync(join(root, path), join(directory, path), { recursive: true });
  }
  return directory;
}

function editJson(directory, path, edit) {
  const file = join(directory, path);
  const value = JSON.parse(readFileSync(file, 'utf8'));
  edit(value);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

test('all native catalogs resolve the same toolkit and discover bundled skills', () => {
  const result = validateMarketplace(root);
  assert(result.skills.includes('implement'));
  assert(result.skills.includes('new-issue'));
  assert(result.skills.includes('plan-issue'));
  assert(result.skills.includes('prove'));
  assert(result.skills.includes('resolve'));
  assert(result.skills.includes('prototype'));
  assert(result.skills.includes('skill-eval'));
  assert(result.skills.includes('address'));
  assert(result.skills.includes('post'));
  assert(!result.skills.includes('address-pr-feedback'));
  assert(!result.skills.includes('post-pr-comments'));
});

test('ship and its independent PR owners are discoverable with complete local contracts', () => {
  const result = validateMarketplace(root);
  assert(!result.skills.includes('prepare-pr'), 'readiness must be owned by pr, not a duplicate skill');
  for (const name of ['ship', 'pr', 'review', 'watch', 'address', 'post', 'resolve', 'prove', 'prototype', 'skill-eval', 'test-plan', 'approve', 'merge', 'implement', 'plan-issue', 'factory']) {
    assert(result.skills.includes(name), `${name} must be discoverable`);
    const file = join(root, 'skills', name, 'SKILL.md');
    const text = readFileSync(file, 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      assert(readFileSync(resolve(dirname(file), target), 'utf8').trim(), `${name}: broken local contract ${target}`);
    }
  }
});

test('renamed PR skills leave no stale routing, policy or bundled contract references', () => {
  const skills = join(root, 'skills');
  const files = ['README.md', 'APPROVALS.yml'].map((path) => join(root, path));
  files.push(...readdirSync(skills, { recursive: true })
    .filter((path) => path.endsWith('.md'))
    .map((path) => join(skills, path)));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /address-pr-feedback|post-pr-comments/, `${file}: stale skill reference`);
    if (!file.startsWith(skills)) continue;
    for (const [, target] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      assert(readFileSync(resolve(dirname(file), target), 'utf8').trim(), `${file}: broken local contract ${target}`);
    }
  }
});

test('PR creators require closing links for completed issues without closing partial or stacked work early', () => {
  const pr = readFileSync(join(root, 'skills', 'pr', 'SKILL.md'), 'utf8');
  assert.match(pr, /## Issue closure/);
  assert.match(pr, /Every newly published PR MUST have at least one real closing issue/);
  assert.match(pr, /Refs`-only or[\s\S]*issue-less publication does not meet/);
  assert.match(pr, /For every issue the PR fully completes, require[\s\S]*`Closes #ID`[\s\S]*PR body/);
  assert.match(pr, /`Closes owner\/repo#ID`[\s\S]*Repeat the keyword/);
  assert.match(pr, /`Refs #ID`[\s\S]*is not a substitute/);
  assert.match(pr, /Use `Refs #ID` only for related or partial work/);
  assert.match(pr, /Assessment reports[\s\S]*without editing/);
  assert.match(pr, /default branch[\s\S]*non-default-base PR[\s\S]*automatic closure pending/);
  assert.match(pr, /Do not[\s\S]*manually close an issue to work around this limitation/);
  assert.match(pr, /After publication[\s\S]*closingIssuesReferences[\s\S]*no unintended[\s\S]*unavailable[\s\S]*delivery gap/);
  for (const name of ['implement', 'new-spec', 'new-adr']) {
    const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    assert.ok(text.includes('[issue-closure contract](../pr/SKILL.md#issue-closure)'), name);
    assert.ok(text.includes('Closes #ID'), `${name}: completed issues require closing clauses`);
  }
});

test('PR publication requires Conventional Commit subjects and titles without rewriting history or read-only metadata', () => {
  const pr = readFileSync(join(root, 'skills', 'pr', 'SKILL.md'), 'utf8');
  const conventional = pr.slice(pr.indexOf('## Conventional publication'), pr.indexOf('## Issue closure'));
  assert.match(conventional, /ALWAYS use Conventional Commits for new commit subjects and PR titles/);
  assert.ok(conventional.includes('<type>[optional scope][!]: <description>'));
  assert.match(conventional, /whole PR[\s\S]*not just the latest commit or branch/);
  assert.match(conventional, /assessment and ready-only actions report mismatches without editing/);
  assert.match(conventional, /read back the actual title/);
  assert.match(conventional, /Never rewrite existing history, amend another commit or force-push/);
  for (const name of ['implement', 'new-spec', 'new-adr']) {
    const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    assert.ok(text.includes('[Conventional Commit contract](../pr/SKILL.md#conventional-publication)'), name);
    assert.match(text, /Conventional Commit title/);
  }
});

test('PR missing-issue publication creates one scoped verified issue but cannot duplicate or close broader work', () => {
  const pr = readFileSync(join(root, 'skills', 'pr', 'SKILL.md'), 'utf8');
  const missing = pr.slice(pr.indexOf('### Missing issue for authorized publication'),
    pr.indexOf('## Publishing:'));
  assert.match(missing, /actual publication request authorizes one scoped delivery-tracking issue/);
  assert.match(missing, /assessment,[\s\S]*ready-only requests and plan\/dry-run modes never grant issue-creation authority/);
  assert.match(missing, /do not create a second tracking issue/);
  assert.match(missing, /actual \[new-issue\][\s\S]*original publication request\/actor/);
  assert.match(missing, /Recover the same[\s\S]*never create a[\s\S]*second copy/);
  assert.match(missing, /open state, full scoped body and receipt/);
  assert.match(missing, /block[\s\S]*publication[\s\S]*Do not silently publish without[\s\S]*an issue/);
  assert.match(missing, /parent feature\/decision remains open/);
  assert.match(missing, /not proof that an issue is already closed or a WIP candidate is validated/);
  const implement = readFileSync(join(root, 'skills', 'implement', 'SKILL.md'), 'utf8');
  assert.match(implement, /Before committing,[\s\S]*original work issue[\s\S]*If none qualifies, block publication; do not create a second delivery/);
  for (const name of ['new-spec', 'new-adr']) {
    const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    assert.match(text, /including one missing scoped delivery issue/);
    assert.match(text, /before committing\/publishing/);
  }
});

test('Factory normalizes merge through Ship while keeping plain draft and Ship modes non-merging', () => {
  const factory = readFileSync(join(root, 'skills', 'factory', 'SKILL.md'), 'utf8');
  const modes = factory.slice(factory.indexOf('### Normalize modes before execution'),
    factory.indexOf('## One active issue'));
  const rows = modes.split('\n').filter((line) => line.startsWith('|'));
  const row = (start) => rows.find((line) => line.startsWith(`| ${start} |`)) ?? '';
  assert.match(row('No flags, or `--mode draft` without `--ship`'), /no readying, approval or merge/);
  assert.match(row('`--mode ready` without `--ship`'), /no native approval or merge/);
  assert.match(row('`--ship` or `--ship --mode draft`'), /ship --approval off[\s\S]*no readying or merge/);
  assert.match(row('`--ship --mode ready`'), /ship --ready --approval off[\s\S]*no merge/);
  assert.match(row('`--merge`, `--ship --merge`, or legacy `--mode merge`'), /ship --merge/);
  assert.match(modes, /non-merge mode combined with `--merge`[\s\S]*reject[\s\S]*before implementation/);
  assert.match(factory, /hand off \*\*immediately after implement's verified draft\*\*/);
  assert.match(factory, /Do not run a separate Factory review\/repair\/readiness pipeline first/);
  assert.doesNotMatch(factory, /gh pr merge|--match-head-commit|Factory may then submit|review` publish the supported approval/);
});

test('Factory batch contract blocks the next issue until its selected endpoint and owned child cleanup', () => {
  const factory = readFileSync(join(root, 'skills', 'factory', 'SKILL.md'), 'utf8');
  assert.match(factory, /deduplicate aliases[\s\S]*preserving the first occurrence[\s\S]*supplied order/);
  assert.match(factory, /Reject empty, ambiguous or[\s\S]*mixed-repository lists/);
  assert.match(factory, /At most one active item/);
  assert.match(factory, /Refresh the actual remote base[\s\S]*before[\s\S]*each new item/);
  assert.match(factory, /each issue its own task[\s\S]*worktree\/branch\/plan-comment\/PR/);
  assert.match(factory, /pause the[\s\S]*batch; do not start the next issue/);
  assert.match(factory, /Actual verified MERGED state and merge commit/);
  assert.match(factory, /queue admission is \*\*queued, not merged\*\*/);
  assert.match(factory, /child already merged[\s\S]*not implemented again/);
  assert.match(factory, /malformed,[\s\S]*missing or mismatched state blocks writes/);
  assert.match(factory, /remaining\s+correction budget, not a fresh allowance/);
  assert.match(factory, /at most five correction\s+cycles per issue/);
  assert.doesNotMatch(factory, /at most two correction/);
  assert.match(factory, /honor explicit finite limits[\s\S]*retain consumed cycles[\s\S]*resume and across a Ship handoff/);
  assert.match(factory, /initial implementation and review-only passes do not consume correction\s+cycles/);
  assert.match(factory, /review-driven improvements[\s\S]*cycles three to five[\s\S]*stop as soon as the\s+selected endpoint is satisfied/);
  assert.match(factory, /separate safeguard[\s\S]*same root cause still applies/);
  assert.match(factory, /continuation is unavailable[\s\S]*paused batch[\s\S]*awaiting resume/);
  assert.match(factory, /\[PR issue closure\]\(\.\.\/pr\/SKILL\.md#issue-closure\)/);
});

test('Factory selects native sessions or regular subagents without duplicating or silently replacing workers', () => {
  const factory = readFileSync(join(root, 'skills', 'factory', 'SKILL.md'), 'utf8');
  assert.match(factory, /Flight Deck plugin available in this host[\s\S]*flight_deck_status[\s\S]*ordinary session in the prepared worktree/);
  assert.match(factory, /No Flight Deck plugin available in this host[\s\S]*full-capability subagent tool/);
  assert.match(factory, /fresh agent for each independent issue, not a recycled worker pool/);
  assert.match(factory, /Plugin presence alone does not prove native availability/);
  assert.match(factory, /Do not silently fall back to a regular subagent or another CLI/);
  assert.match(factory, /readiness handshake[\s\S]*not implementation/);
  assert.match(factory, /Record[\s\S]*launch receipt[\s\S]*send one bound start message/);
  assert.match(factory, /Never automatically launch a\s+second executor for the same worktree/);
  assert.match(factory, /changed backend or replacement executor requires explicit owner\s+intent and verified prior quiescence/);
});

test('Factory executor owns the complete feature chain and communicates scoped results to the parent', () => {
  const file = join(root, 'skills', 'factory', 'references', 'executor-contract.md');
  const executor = readFileSync(file, 'utf8');
  assert.match(executor, /one selected feature end to end/);
  assert.match(executor, /Do not dispatch\s+another feature executor, advance the parent cursor/);
  assert.match(executor, /first\s+turn performs no item writes/);
  assert.match(executor, /Begin only after a matching parent start message and recorded launch identity/);
  assert.match(executor, /host does not expose your own ID[\s\S]*rather than inventing one/);
  assert.match(executor, /start arrives before its receipt is recorded, return \*\*waiting\*\*/);
  assert.match(executor, /functional\/e2e verification/);
  assert.match(executor, /full-plan comment on the selected original issue/);
  assert.match(executor, /original issue and plan-comment receipt/);
  assert.doesNotMatch(executor, /full-plan issue|source\/plan issue/);
  assert.match(executor, /Continue in this executor after implement returns/);
  assert.match(executor, /Do not create another agent\/session for post-implementation work/);
  assert.match(executor, /context-needed[\s\S]*Bind each to batch\/cursor\/generation/);
  assert.match(executor, /Pause the affected work until the\s+parent replies/);
  assert.match(executor, /parent independently verifies them and alone advances/);
  assert.match(executor, /native merge is queued, report \*\*waiting\*\*, not\s+terminal success/);
  const factory = readFileSync(join(root, 'skills', 'factory', 'SKILL.md'), 'utf8');
  assert.match(factory, /read_agent[\s\S]*write_agent/);
  assert.match(factory, /queue_prompt[\s\S]*get_session_status`\/`get_recent_progress/);
  assert.match(factory, /Only the parent writes the batch\/cursor record/);
  assert.match(factory, /finished agent\s+turn or terminal claim alone is not completion/);
});

test('Implement and Ship preserve distinct Factory parent and executor bindings without bypassing gates', () => {
  const implement = readFileSync(join(root, 'skills', 'implement', 'SKILL.md'), 'utf8');
  assert.match(implement, /Factory executor contract/);
  assert.match(implement, /stopped or mismatched bindings block writes/);
  assert.match(implement, /parent-prepared task worktree instead of creating a second/);
  assert.match(implement, /satisfying this execution's\s+plan-issue gate/);
  const ship = readFileSync(join(root, 'skills', 'ship', 'SKILL.md'), 'utf8');
  assert.match(ship, /parent session and execution session are\s+distinct/);
  assert.match(ship, /same feature executor, not the\s+orchestrator or a newly launched worker/);
  assert.match(ship, /separate Ship run ID/);
  const watch = readFileSync(join(root, 'skills', 'ship', 'references', 'watch-contract.md'), 'utf8');
  assert.match(watch, /executor identity\/generation\s+and start binding/);
  assert.match(watch, /watch's session is the executor, not the original\s+orchestrator/);
  assert.match(watch, /superseded executor blocks new writes/);
  assert.match(watch, /without\s+editing the parent cursor/);
  assert.match(watch, /Legacy same-session bindings remain same-session/);
});

test('Ship explicitly accepts scoped Factory consent and returns terminal results without advancing the batch', () => {
  const ship = readFileSync(join(root, 'skills', 'ship', 'SKILL.md'), 'utf8');
  const caller = ship.slice(ship.indexOf('### Factory caller contract'), ship.indexOf('An explicit start authorizes'));
  assert.match(caller, /original user's conditional[\s\S]*`--merge` consent/);
  assert.match(caller, /Direct Ship invocations keep their existing behavior/);
  assert.match(caller, /verified parent batch ID\/state path[\s\S]*frozen-list cursor/);
  assert.match(caller, /recover[\s\S]*same matching child[\s\S]*remaining budget/);
  assert.match(caller, /inactive \*\*caller handoff\*\*[\s\S]*rather than asking/);
  assert.match(caller, /stop only this child's owned jobs[\s\S]*uncertain cleanup/);
  assert.match(caller, /Only the Factory owner[\s\S]*may advance its cursor/);
  const watch = readFileSync(join(root, 'skills', 'ship', 'references', 'watch-contract.md'), 'utf8');
  assert.match(watch, /Factory caller, only when explicitly bound/);
  assert.match(watch, /Before any child write[\s\S]*current issue\/cursor\/PR[\s\S]*parent is not stopped or completed/);
  assert.match(watch, /review\/watch\/approval\/merge ticks never\s+start another issue/);
  assert.match(watch, /remaining correction budget is exhausted[\s\S]*never reset that shared[\s\S]*counter/);
});

test('Ship schedules one short checkpoint rather than independent role prompts', () => {
  const ship = readFileSync(join(root, 'skills', 'ship', 'SKILL.md'), 'utf8');
  const prompts = [...ship.matchAll(/^\/every .+$/gm)].map((match) => match[0]);
  assert.equal(prompts.length, 1, 'one native prompt template for every phase');
  assert.match(prompts[0], /^\/every <checkpoint-cadence> Ship checkpoint/);
  assert.match(prompts[0], /run <run-id>, generation <generation>, state <absolute-state-path>/);
  assert.ok(prompts[0].length < 500, 'history and procedures belong in the record/contract');
  assert.match(ship, /at most one active native checkpoint schedule per PR\/run/);
  assert.match(ship, /`--review-every`[\s\S]*`--merge-every`/);
  assert.match(ship, /shortest enabled cadence[\s\S]*do not silently discard a requested shorter cadence/);
  assert.match(ship, /dirty prerequisite[\s\S]*do not wait an\s+extra interval/);
  assert.match(ship, /after work settles/);
  assert.match(ship, /Do not invent self-paced\/one-shot creation fields/);
  assert.match(ship, /queued prompts:[\s\S]*not\s+their display or model-turn overhead/);
  assert.doesNotMatch(ship, /create the review\/watch prompts|Add the approval\s+prompt|Add a merge prompt/);
});

test('Ship checkpoint dispatches due owners sequentially without weakening proof, consent or Factory guards', () => {
  const contract = readFileSync(join(root, 'skills', 'ship', 'references', 'watch-contract.md'), 'utf8');
  const pass = contract.slice(contract.indexOf('## Sequential checkpoint pass'),
    contract.indexOf('## Legacy schedule migration'));
  const phases = ['Resolve/watch', 'Review', 'Prove', 'Readiness/approval', 'Merge', 'Settle/handoff'];
  const positions = phases.map((name, index) => pass.indexOf(`${index + 1}. **${name}:**`));
  assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])));
  assert.match(pass, /one shared compact snapshot/i);
  assert.match(pass, /only due owners sequentially/);
  assert.match(pass, /Persist phase receipts[\s\S]*unchanged valid evidence is not due work/);
  assert.match(pass, /Self-author contribution is cached unavailable/);
  assert.match(pass, /only with explicit recorded merge authority[\s\S]*every current\s+policy\/native gate/i);
  assert.match(pass, /fails or changes blocks its dependent phases/);
  assert.match(pass, /no pending repair[\s\S]*next\s+bounded pass, never a recursive same-pass/);
  assert.match(pass, /Use original correction limits and the Factory caller contract/);
  assert.match(pass, /exhausted budget blocks new repairs, not completion of review\/proof/);
  assert.match(pass, /Component owners never schedule a checkpoint or resume another Factory issue/);
  assert.match(pass, /stable human-only blocker or an exhausted repair budget[\s\S]*prevents a required repair[\s\S]*cancel owned jobs and report once/);
});

test('Ship rejects stale ticks and cannot replace uncertain or unfinished owned schedules', () => {
  const contract = readFileSync(join(root, 'skills', 'ship', 'references', 'watch-contract.md'), 'utf8');
  assert.match(contract, /Before any GitHub reads\/writes[\s\S]*obsolete\/missing checkpoint[\s\S]*duplicate running pass[\s\S]*nextEligibleAt/);
  assert.match(contract, /reconcile its actual owned execution[\s\S]*timestamp alone cannot release unknown work/);
  assert.match(contract, /A late tick|No catch-up replay/);
  assert.match(contract, /Before starting a pass, record its running pass ID\/generation/);
  const migration = contract.slice(contract.indexOf('## Legacy schedule migration'),
    contract.indexOf('## Cheap probe'));
  assert.match(migration, /same run and original authority/);
  assert.match(migration, /unknown ownership is a blocker/);
  assert.match(migration, /cancel \*\*all verified legacy owned IDs\*\*[\s\S]*verify cancellation[\s\S]*increment generation/);
  assert.match(migration, /uncertain[\s\S]*no replacement create/);
  assert.match(migration, /old component prompt returns\s+locally before any GitHub reads\/writes/);
  assert.match(migration, /No cross-session edits/);
  assert.match(migration, /never resets consumed repair budgets/);
});

test('rejects compatibility-manifest version drift', (t) => {
  const directory = fixture(t);
  editJson(directory, '.claude-plugin/plugin.json', (value) => {
    value.version = '0.0.0';
  });
  assert.throws(() => validateMarketplace(directory), /version drift/);
});

test('rejects divergent Copilot and Claude catalogs', (t) => {
  const directory = fixture(t);
  editJson(directory, '.claude-plugin/marketplace.json', (value) => {
    value.plugins[0].name = 'different-toolkit';
  });
  assert.throws(() => validateMarketplace(directory), /catalogs must match/);
});

test('rejects symlink-only Claude metadata that breaks ordinary Windows checkouts', (t) => {
  const directory = fixture(t);
  const metadata = join(directory, '.claude-plugin');
  rmSync(metadata, { recursive: true });
  symlinkSync(join(directory, '.github', 'plugin'), metadata, 'junction');
  assert.throws(() => validateMarketplace(directory), /real directory, not a symlink/);
});

test('rejects a plugin path that resolves outside the marketplace root', (t) => {
  const directory = fixture(t);
  for (const path of ['.github/plugin/marketplace.json', '.claude-plugin/marketplace.json']) {
    editJson(directory, path, (value) => {
      value.plugins[0].source = '../other-plugin';
    });
  }
  assert.throws(() => validateMarketplace(directory), /repository root/);
});

test('rejects Codex catalog identity and source drift', (t) => {
  for (const [label, edit, expected] of [
    ['identity', (value) => { value.plugins[0].name = 'wrong'; }, /identity drift/],
    ['source', (value) => { value.plugins[0].source.path = './missing'; }, /Codex plugin source/],
  ]) {
    const directory = fixture(t);
    editJson(directory, '.agents/plugins/marketplace.json', edit);
    assert.throws(() => validateMarketplace(directory), expected, label);
  }
});

test('rejects renamed skills and missing descriptions', (t) => {
  for (const [label, edit, expected] of [
    ['name', (text) => text.replace('name: new-issue', 'name: wrong'), /must match directory/],
    ['description', (text) => text.replace(/description: >[\s\S]*?\n---/, 'description: ""\n---'), /empty description/],
  ]) {
    const directory = fixture(t);
    const file = join(directory, 'skills', 'new-issue', 'SKILL.md');
    writeFileSync(file, edit(readFileSync(file, 'utf8')));
    assert.throws(() => validateMarketplace(directory), expected, label);
  }
});

test('rejects missing skill entrypoints and undocumented bundled skills', (t) => {
  const directory = fixture(t);
  const skillFile = join(directory, 'skills', 'new-issue', 'SKILL.md');
  const text = readFileSync(skillFile, 'utf8');
  rmSync(skillFile);
  assert.throws(() => validateMarketplace(directory), /ENOENT/);
  writeFileSync(skillFile, text);
  const readme = join(directory, 'README.md');
  writeFileSync(readme, readFileSync(readme, 'utf8').replaceAll('skills/new-issue/SKILL.md', 'removed'));
  assert.throws(() => validateMarketplace(directory), /README must link/);
});

test('rejects workspace initialization that permits implicit invocation', (t) => {
  for (const [path, from, to, expected] of [
    ['skills/init-toolkit/SKILL.md', 'disable-model-invocation: true', 'disable-model-invocation: false', /disable implicit invocation/],
    ['skills/init-toolkit/agents/openai.yaml', 'allow_implicit_invocation: false', 'allow_implicit_invocation: true', /disable Codex implicit invocation/],
  ]) {
    const directory = fixture(t);
    const file = join(directory, path);
    writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));
    assert.throws(() => validateMarketplace(directory), expected);
  }
});
