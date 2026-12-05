import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const ship = read('skills/ship/SKILL.md');
const factory = read('skills/factory/SKILL.md');

test('new Ship/Factory starts select gated merge while explicit non-merge requests remain opt-outs', () => {
  const endpoints = ship.slice(ship.indexOf('### Select the endpoint before execution'),
    ship.indexOf('### Factory caller contract'));
  assert.match(endpoints, /Normal `\/ship`, or `--merge`, or `--mode merge`[\s\S]*Merge after all current gates pass/);
  assert.match(endpoints, /`--mode draft`[\s\S]*no readying or merge/);
  assert.match(endpoints, /standalone `--ready` without merge selection[\s\S]*no merge/);
  assert.match(endpoints, /Reject contradictory explicit merge\/non-merge modes[\s\S]*before writes/);
  assert.match(endpoints, /`--approval off`[\s\S]*does not make default Ship non-merging/);
  assert.match(factory, /`--ship` defaults to merge only for an actual Factory start without an explicit[\s\S]*draft\/ready mode/);
  assert.match(read('skills/ship/references/watch-contract.md'),
    /Draft PR at an explicit draft endpoint[\s\S]*no new ready\/merge invitation/);
  const handoff = ship.slice(ship.indexOf('## Human handoff (default)'), ship.indexOf('## One sequential checkpoint'));
  assert.match(handoff, /explicit non-merge endpoint[\s\S]*do not invite or ask for a broader merge endpoint/);
  assert.doesNotMatch(handoff, /Offer eligible explicit merge|use the host's structured question tool/);
});

test('original consent is explicit in readiness/start and preserved through component handoffs', () => {
  const executor = read('skills/factory/references/executor-contract.md');
  assert.match(factory, /Record an original consent reference before launch[\s\S]*Forward it in readiness\/start, Implement, Ship and component/);
  assert.match(executor, /Original consent <reference, actual invocation, verified actor\/access and scope>/);
  assert.match(executor, /do not ask for the same ready\/merge consent/);
  assert.match(executor, /Explicit draft\/ready endpoints[\s\S]*must not inherit Ship's default merge selection/);
  for (const file of [
    'skills/implement/SKILL.md', 'skills/ship/SKILL.md',
    'skills/ship/references/watch-contract.md', 'skills/approve/SKILL.md',
    'skills/merge/SKILL.md', 'skills/pr/SKILL.md',
  ]) {
    const text = read(file);
    assert.match(text, /original[\s\S]*consent reference/i, file);
    assert.match(text, /normalized\s+endpoint/, file);
  }
  assert.match(ship, /asks the parent for missing context rather than repeating the[\s\S]*developer's merge question/);
  assert.match(ship, /Rebind the original consent to a new valid candidate/);
});

test('defaults and generated flags cannot promote legacy runs or bypass actual policy/native gates', () => {
  const watch = read('skills/ship/references/watch-contract.md');
  assert.match(ship, /legacy non-merge runs remain non-merging[\s\S]*Missing original provenance is blocked/);
  assert.match(factory, /new[\s\S]*`--ship` default cannot promote an existing non-merge batch on resume/);
  assert.match(watch, /a new default, generated flag or timer cannot create consent/);
  assert.match(ship, /not a new per-candidate human reply[\s\S]*native GitHub approving review/);
  const approve = read('skills/approve/SKILL.md');
  assert.match(approve, /stricter base policy remains binding/);
  assert.match(approve, /self-author[\s\S]*cannot submit `APPROVE`/);
  const policy = read('APPROVALS.md');
  assert.match(policy, /default Ship and Factory `--ship` without a[\s\S]*non-merge override/);
  assert.match(policy, /Proposed policy[\s\S]*changes cannot authorize their own approval or merge/);
  assert.match(policy, /does not waive independent\/native reviews, tool permissions, changed-policy[\s\S]*renewal or manual-only\/high-risk conditions/);
});
