import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKPOINTS, buildConsult, ledgerStatus, mergeConfig, resolveAdvisor } from '../skills/advisor/scripts/advisor.mjs';

const script = fileURLToPath(new URL('../skills/advisor/scripts/advisor.mjs', import.meta.url));
const catalog = [{ id: 'gpt-6-luna', efforts: ['high'] }, { id: 'gpt-6.1-sol', efforts: ['high'] },
  { id: 'gpt-6.2-sol', efforts: ['high', 'xhigh'] }, { id: 'gpt-6.3-sol-fast', efforts: ['high'] }];

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'advisor-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const checkout = join(directory, 'checkout');
  execFileSync('git', ['init', '-q', checkout]);
  return { directory, checkout, ledger: join(directory, 'ledger.json') };
}
const packet = (checkout, extra = {}) => ({ id: 'plan-1', checkpoint: 'plan', checkout,
  question: 'Is streaming through the existing validator sound?', context: 'Issue asks for a CSV import.',
  options: ['Stream rows (preferred)'], evidence: ['validator tests pass'], paths: ['src/validator.ts'], ...extra });

test('the advisor resolves the latest full sol model from any host catalog form', () => {
  assert.deepEqual(resolveAdvisor(mergeConfig(), catalog), { model: 'gpt-6.2-sol', reasoning_effort: 'high' });
  assert.deepEqual(resolveAdvisor(mergeConfig(), catalog.map((entry) => entry.id)).model, 'gpt-6.2-sol');
  assert.equal(resolveAdvisor(mergeConfig(), { source: 'native-sdk', models: catalog }).model, 'gpt-6.2-sol');
  assert.equal(resolveAdvisor(mergeConfig({ model: 'gpt-6.1-sol' }), catalog).model, 'gpt-6.1-sol');
  assert.throws(() => resolveAdvisor(mergeConfig({ effort: 'low' }), catalog), /does not support effort 'low'/);
  assert.throws(() => resolveAdvisor(mergeConfig({ model: 'terra' }), catalog), /No live catalog model matches/);
  assert.throws(() => resolveAdvisor(mergeConfig(), { source: 'offline', models: catalog }), /live host model catalog/);
  assert.throws(() => mergeConfig({ maxConsults: 0 }), /Invalid advisor configuration/);
  assert.throws(() => mergeConfig({ workers: 2 }), /allowed keys enabled, model, effort, maxConsults/);
});

test('consults build a read-only, self-contained advisor contract within the ledger budget', (t) => {
  const { checkout, ledger } = fixture(t);
  assert.equal(ledgerStatus(mergeConfig({ maxConsults: 2 }), ledger).used, 0);
  assert.equal(existsSync(ledger), false);
  const result = buildConsult(packet(checkout), mergeConfig({ maxConsults: 2 }), catalog, { ledger });
  assert.deepEqual(result.request, { model: 'gpt-6.2-sol', reasoning_effort: 'high' });
  assert.match(result.prompt, /^Advisor consult: plan-1 \(plan\)\.\n/);
  assert.match(result.prompt, /Advise only: do not edit files[\s\S]*do not see the executor transcript/);
  assert.match(result.prompt, /ONE batch of parallel calls[\s\S]*one targeted follow-up batch/);
  assert.ok(result.prompt.includes(`Checkpoint: ${CHECKPOINTS.plan}`));
  assert.match(result.prompt, /Question: Is streaming[\s\S]*Options considered:\n- Stream rows[\s\S]*Paths you may read:\n- src\/validator\.ts/);
  assert.match(result.prompt, /Return at most 200 words: Recommendation[\s\S]*Confidence/);
  assert.match(result.controller, /one synchronous native task named "plan-1" \(fill any name or description[\s\S]*read-only agent type[\s\S]*do not poll[\s\S]*win over advice/);
  assert.equal(result.used, 1);
  const review = buildConsult(packet(checkout, { id: 'review-1', checkpoint: 'review' }),
    mergeConfig({ maxConsults: 2 }), catalog, { ledger });
  assert.match(review.prompt, /Passing acceptance is not quality approval[\s\S]*untracked files and changed tests/);
  assert.match(review.prompt, /named unresolved concern[\s\S]*affected error path or cross-module boundary/);
  assert.match(review.prompt, /do not re-audit the whole change or repeat validated checks/);
  assert.match(review.prompt, /smallest reproducing input or missing assertion/);
  assert.throws(() => buildConsult(packet(checkout, { id: 'stuck-1', checkpoint: 'stuck' }), mergeConfig({ maxConsults: 2 }),
    catalog, { ledger }), /Advisor budget exhausted \(2\/2\)/);
  assert.deepEqual(ledgerStatus(mergeConfig({ maxConsults: 2 }), ledger).consults.map((entry) => entry.checkpoint), ['plan', 'review']);
  assert.throws(() => buildConsult(packet(checkout), mergeConfig({ enabled: false }), catalog, { ledger: join(checkout, '..', 'other.json') }),
    /Advisor mode is off/);
});

test('invalid packets are rejected with actionable messages', (t) => {
  const { checkout } = fixture(t);
  assert.throws(() => buildConsult(packet(checkout, { files: [] }), mergeConfig(), catalog), /unknown key\(s\) files; allowed id/);
  assert.throws(() => buildConsult(packet(checkout, { checkpoint: 'deploy' }), mergeConfig(), catalog),
    /checkpoint must be one of plan, review, stuck, decision/);
  assert.throws(() => buildConsult(packet(checkout, { paths: ['../secrets'] }), mergeConfig(), catalog), /repo-relative without \.\./);
  assert.throws(() => buildConsult(packet('relative/path'), mergeConfig(), catalog), /checkout must be an existing absolute path/);
  assert.throws(() => buildConsult(packet(checkout, { context: '' }), mergeConfig(), catalog), /context is required/);
});

test('the CLI prints usage, resolves, consults with a ledger and reports status', (t) => {
  const { directory, checkout, ledger } = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  for (const args of [[], ['--help']]) {
    const help = run(...args);
    assert.equal(help.status, 0);
    assert.match(JSON.parse(help.stdout).commands.consult, /--ledger/);
  }
  const catalogFile = join(directory, 'models.json');
  writeFileSync(catalogFile, JSON.stringify(catalog));
  mkdirConfig(checkout, { maxConsults: 1 });
  const resolved = JSON.parse(run('resolve', '--catalog', catalogFile, '--checkout', checkout).stdout);
  assert.deepEqual(resolved, { enabled: true, advisor: { model: 'gpt-6.2-sol', reasoning_effort: 'high' }, maxConsults: 1 });
  const packetFile = join(directory, 'packet.json');
  writeFileSync(packetFile, JSON.stringify(packet(checkout)));
  const consulted = run('consult', packetFile, '--catalog', catalogFile, '--ledger', ledger);
  assert.equal(consulted.status, 0, consulted.stderr);
  assert.equal(JSON.parse(consulted.stdout).request.model, 'gpt-6.2-sol');
  assert.ok(existsSync(ledger));
  const exhausted = run('consult', packetFile, '--catalog', catalogFile, '--ledger', ledger);
  assert.equal(exhausted.status, 1);
  assert.match(JSON.parse(exhausted.stderr).error, /budget exhausted \(1\/1\)/);
  assert.doesNotMatch(JSON.parse(exhausted.stderr).error, /reserve a review slot|required review was completed/);
  const status = JSON.parse(run('status', '--ledger', ledger, '--checkout', checkout).stdout);
  assert.equal(status.used, 1);
  assert.equal(status.remaining, 0);
  assert.equal(run('consult', packetFile).status, 1);
});

function mkdirConfig(checkout, config) {
  mkdirSync(join(checkout, '.workloom'), { recursive: true });
  writeFileSync(join(checkout, '.workloom', 'advisor.json'), JSON.stringify(config));
}
