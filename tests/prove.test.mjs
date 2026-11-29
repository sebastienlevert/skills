import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProof, verifyPublished } from '../skills/prove/scripts/check-proof.mjs';

const headSha = 'a'.repeat(40), baseSha = 'b'.repeat(40);
const checker = resolve(dirname(fileURLToPath(import.meta.url)), '../skills/prove/scripts/check-proof.mjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=', 'base64');
const assetUrl = 'https://github.com/user-attachments/assets/abc-123';

function fixture(t, ui = false) {
  const directory = mkdtempSync(join(tmpdir(), 'workloom-proof-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'checkout'), artifacts = join(directory, 'evidence');
  mkdirSync(root); mkdirSync(artifacts);
  writeFileSync(join(root, 'feature.txt'), 'Original behavior\n');
  writeFileSync(join(artifacts, 'check.txt'), 'Observed: expected behavior passed.\n');
  writeFileSync(join(artifacts, 'screen.png'), png);
  const file = (home, path) => ({ path, sha256: hash(readFileSync(join(home, path))) });
  const proof = {
    version: 1, purpose: 'delivery', surface: ui ? 'ui' : 'non-ui',
    target: { host: 'github.com', repository: 'owner/repo', pr: 42, headSha, baseSha },
    ask: 'The requested behavior works.',
    inputs: [file(root, 'feature.txt')],
    checks: [{ id: 'behavior', kind: 'command', level: 'observed', status: 'pass',
      method: 'Existing targeted runner', summary: 'Expected behavior passed.', evidence: file(artifacts, 'check.txt') }],
    assets: ui ? [{ id: 'screen', kind: 'image', caption: 'Observed final state',
      file: file(artifacts, 'screen.png'), url: assetUrl }] : [],
    acceptance: [{ id: 'primary', criterion: 'Requested behavior', expected: 'Expected final state',
      observed: 'Final state was observed', status: 'pass', surface: ui ? 'ui' : 'non-ui',
      checks: ['behavior'], assets: ui ? ['screen'] : [] }],
    limits: ['Only the named scenario was exercised.'],
  };
  const url = 'https://github.com/owner/repo/pull/42#issuecomment-123';
  const body = [proof.ask, headSha, baseSha, 'Requested behavior', 'Expected final state',
    'Final state was observed', ...proof.limits, ...(ui ? [`![Observed final state](${assetUrl})`] : [])].join('\n\n');
  proof.publication = { url, bodySha256: hash(body) };
  const remote = {
    pr: { number: 42, state: 'open', head: { sha: headSha }, base: { sha: baseSha, repo: { full_name: 'owner/repo' } } },
    comment: { id: 123, html_url: url, body, user: { login: 'writer' } },
    media: ui ? [{ id: 'screen', sha256: hash(png) }] : [],
  };
  return { directory, root, artifacts, proof, remote,
    options: { root, artifacts, headSha, baseSha, phase: 'published', remote, login: 'writer' } };
}

test('valid current evidence needs a verified comment before it is delivery proof', (t) => {
  const value = fixture(t);
  assert.equal(checkProof(value.proof, { ...value.options, phase: 'captured' }).status, 'captured');
  assert.equal(checkProof(value.proof, value.options).status, 'proven');
  assert.equal(checkProof(value.proof, { ...value.options, remote: undefined }).status, 'blocked');
  assert.equal(checkProof(value.proof, value.options).independentlyVerified, false);
});

test('changed inputs, evidence and remote candidate invalidate the recorded proof', (t) => {
  for (const change of ['input', 'evidence', 'head', 'base']) {
    const value = fixture(t);
    if (change === 'input') writeFileSync(join(value.root, 'feature.txt'), 'Changed behavior\n');
    if (change === 'evidence') writeFileSync(join(value.artifacts, 'check.txt'), 'Different observed result\n');
    if (change === 'head') value.remote.pr.head.sha = 'c'.repeat(40);
    if (change === 'base') value.remote.pr.base.sha = 'c'.repeat(40);
    assert.equal(checkProof(value.proof, value.options).status, 'stale', change);
  }
});

test('missing, failed and malformed acceptance cannot be hidden by green evidence', (t) => {
  for (const mutate of [
    (proof) => { proof.acceptance = []; },
    (proof) => { proof.acceptance[0].status = 'fail'; },
    (proof) => { proof.acceptance[0].checks = ['missing']; },
    (proof) => { proof.checks[0].status = 'blocked'; },
    (proof) => { proof.acceptance = [null]; },
    (proof) => { proof.checks.push(proof.checks[0]); },
  ]) {
    const value = fixture(t); mutate(value.proof);
    assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  }
});

test('UI proof needs exercised assertions, unchanged media and correct hosted embeds', (t) => {
  const value = fixture(t, true);
  assert.equal(checkProof(value.proof, value.options).status, 'proven');
  value.proof.acceptance[0].assets = [];
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.proof.acceptance[0].assets = ['screen'];
  value.proof.checks[0].level = 'inspection';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.proof.checks[0].level = 'observed';
  value.proof.assets[0].url = 'https://other.example/screen.png';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.proof.assets[0].url = assetUrl;
  value.remote.comment.body = value.remote.comment.body.replace(`![Observed final state](${assetUrl})`, assetUrl);
  value.proof.publication.bodySha256 = hash(value.remote.comment.body);
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
});

test('a partial upload, changed body or wrong author cannot count as complete publication', (t) => {
  for (const mutate of [
    (value) => { value.remote.comment.body += '\nEdited afterward'; },
    (value) => { value.remote.comment.user.login = 'other'; },
    (value) => { value.remote.comment.id = 124; },
    (value) => { delete value.proof.assets[0].url; },
    (value) => { value.remote.pr.base.repo.full_name = 'other/repo'; },
    (value) => { value.remote.media[0].sha256 = '0'.repeat(64); },
    (value) => {
      value.remote.comment.body = value.remote.comment.body.replace('Final state was observed', 'Not observed');
      value.proof.publication.bodySha256 = hash(value.remote.comment.body);
    },
  ]) {
    const value = fixture(t, true); mutate(value);
    assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  }
});

test('media inside code examples or hidden comments does not count as a rendered attachment', (t) => {
  for (const wrap of [
    (embed) => `\`\`\`markdown\n\n${embed}\n\n\`\`\``,
    (embed) => `~~~~\n${embed}\n~~~~`,
    (embed) => `<!-- ${embed} -->`,
    (embed) => `\`${embed}\``,
    (embed) => `\`\n${embed}\n\``,
    (embed) => `> \`\`\`\n> ${embed}\n> \`\`\``,
    (embed) => `    ${embed}`,
    (embed) => `<pre>${embed}</pre>`,
    (embed) => `\\${embed}`,
  ]) {
    const value = fixture(t, true);
    const embed = `![Observed final state](${assetUrl})`;
    value.remote.comment.body = value.remote.comment.body.replace(embed, wrap(embed));
    value.proof.publication.bodySha256 = hash(value.remote.comment.body);
    assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  }
});

test('record paths cannot read outside authorized roots, including via a linked folder', (t) => {
  const value = fixture(t);
  value.proof.inputs[0].path = '../evidence/check.txt';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.proof.inputs[0].path = 'linked/check.txt';
  symlinkSync(value.artifacts, join(value.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
});

test('sampled/exhaustive claims need their domain and prototypes cannot become delivery proof', (t) => {
  const value = fixture(t);
  value.proof.checks[0].level = 'exhaustive';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.proof.checks[0].bounds = 'All states of the three-state fixture; excludes network and concurrency.';
  assert.equal(checkProof(value.proof, value.options).status, 'proven');
  value.proof.purpose = 'prototype';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.remote.comment.body += '\n\nPrototype: fixture data, no production verification.';
  value.proof.publication.bodySha256 = hash(value.remote.comment.body);
  assert.equal(checkProof(value.proof, value.options).status, 'prototype');
});

test('unsupported media and video image-Markdown do not establish visible experience evidence', (t) => {
  const value = fixture(t, true);
  writeFileSync(join(value.artifacts, 'screen.png'), 'Not an image');
  value.proof.assets[0].file.sha256 = hash('Not an image');
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  const video = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(8)]);
  writeFileSync(join(value.artifacts, 'screen.png'), video);
  value.proof.assets[0].file.sha256 = hash(video);
  value.remote.media[0].sha256 = hash(video);
  value.proof.assets[0].kind = 'video';
  assert.equal(checkProof(value.proof, value.options).status, 'blocked');
  value.remote.comment.body = value.remote.comment.body.replace(`![Observed final state](${assetUrl})`, assetUrl);
  value.proof.publication.bodySha256 = hash(value.remote.comment.body);
  assert.equal(checkProof(value.proof, value.options).status, 'proven');
});

test('publication reads are exact-destination GETs and never execute recorded commands', (t) => {
  const value = fixture(t);
  const calls = [];
  const result = verifyPublished(value.proof, (command, args) => {
    calls.push([command, args]);
    const endpoint = args.at(-1);
    return JSON.stringify(endpoint === 'user' ? { login: 'writer' } :
      endpoint.endsWith('/comments/123') ? value.remote.comment : value.remote.pr);
  });
  assert.equal(checkProof(value.proof, { ...value.options, ...result }).status, 'proven');
  assert.deepEqual(calls.map(([, args]) => args.at(-1)),
    ['user', 'repos/owner/repo/issues/comments/123', 'repos/owner/repo/pulls/42', 'user']);
  assert(calls.every(([command, args]) => command === 'gh' &&
    args.slice(0, 5).join(' ') === 'api --hostname github.com --method GET'));
  value.proof.publication.url = 'https://other.example/issuecomment-123';
  assert.throws(() => verifyPublished(value.proof, () => assert.fail('Unexpected read')), /destination/);
});

test('published media is read from the canonical host and checked against actual capture bytes', (t) => {
  const value = fixture(t, true);
  const calls = [];
  const result = verifyPublished(value.proof, (command, args) => {
    calls.push(args.at(-1));
    const endpoint = args.at(-1);
    return endpoint === assetUrl ? png : JSON.stringify(endpoint === 'user' ? { login: 'writer' } :
      endpoint.endsWith('/comments/123') ? value.remote.comment : value.remote.pr);
  });
  assert(calls.includes(assetUrl));
  assert.equal(checkProof(value.proof, { ...value.options, ...result }).status, 'proven');
  const wrong = verifyPublished(value.proof, (command, args) => args.at(-1) === assetUrl ?
    Buffer.from('wrong bytes') : JSON.stringify(args.at(-1) === 'user' ? { login: 'writer' } :
      args.at(-1).endsWith('/comments/123') ? value.remote.comment : value.remote.pr));
  assert.equal(checkProof(value.proof, { ...value.options, ...wrong }).status, 'blocked');
});

test('CLI checks a clean exact revision without GitHub calls; dirty or stale evidence fails', (t) => {
  const value = fixture(t);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: value.root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init'); git('config', 'user.name', 'Proof fixture');
  git('config', 'user.email', 'fixture@example.invalid'); git('config', 'commit.gpgsign', 'false');
  git('add', 'feature.txt'); git('commit', '-m', 'Proof fixture',
    '-m', 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\nCopilot-Session: acdd21bd-2b68-4676-905e-b94b51d08a52');
  value.proof.target.headSha = git('rev-parse', 'HEAD');
  value.proof.target.baseSha = value.proof.target.headSha;
  const file = join(value.directory, 'proof.json');
  writeFileSync(file, JSON.stringify(value.proof));
  const run = () => spawnSync(process.execPath, [checker, file, '--root', value.root, '--artifacts', value.artifacts], { encoding: 'utf8' });
  const accepted = run();
  assert.equal(accepted.status, 0, accepted.stdout);
  assert.equal(JSON.parse(accepted.stdout).status, 'captured');
  writeFileSync(join(value.root, 'feature.txt'), 'Changed after proof');
  assert.equal(run().status, 1);
  git('add', 'feature.txt'); git('commit', '-m', 'Fixture change',
    '-m', 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\nCopilot-Session: acdd21bd-2b68-4676-905e-b94b51d08a52');
  assert.equal(JSON.parse(run().stdout).status, 'stale');
});
