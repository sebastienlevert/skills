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
  assert.match(pr, /For every issue the PR fully completes, require[\s\S]*`Closes #ID`[\s\S]*PR body/);
  assert.match(pr, /`Closes owner\/repo#ID`[\s\S]*Repeat the keyword/);
  assert.match(pr, /`Refs #ID`[\s\S]*is not a substitute/);
  assert.match(pr, /Use `Refs #ID` only for related or partial work/);
  assert.match(pr, /Assessment reports[\s\S]*without editing/);
  assert.match(pr, /default branch[\s\S]*non-default-base PR[\s\S]*automatic closure pending/);
  assert.match(pr, /Do not[\s\S]*manually close an issue to work around this limitation/);
  assert.match(pr, /After publication[\s\S]*closingIssuesReferences[\s\S]*no unintended[\s\S]*unavailable[\s\S]*delivery gap/);
  for (const name of ['implement', 'new-spec', 'new-adr', 'plan-issue']) {
    const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    assert.ok(text.includes('[issue-closure contract](../pr/SKILL.md#issue-closure)'), name);
    assert.ok(text.includes('Closes #ID'), `${name}: completed issues require closing clauses`);
  }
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
