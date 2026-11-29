import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 8192;
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const list = (value) => Array.isArray(value) && value.length <= 100;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const levels = new Set(['inspection', 'observed', 'sampled', 'bounded', 'exhaustive']);

function validTarget(target) {
  return object(target) && typeof target.host === 'string' &&
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(target.host) &&
    typeof target.repository === 'string' && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(target.repository) &&
    target.repository.split('/').every((part) => !['.', '..'].includes(part)) &&
    Number.isSafeInteger(target.pr) && target.pr > 0 && sha(target.headSha) && sha(target.baseSha);
}

function evidenceFile(root, file) {
  if (!object(file) || !text(file.path) || !digest(file.sha256) ||
    isAbsolute(file.path) || /^[a-z]:/i.test(file.path) ||
    file.path.split(/[\\/]/).some((part) => !part || part === '..' || part === '.')) {
    throw new Error('Invalid relative evidence path or SHA-256');
  }
  const home = realpathSync(root);
  const path = realpathSync(resolve(home, ...file.path.split(/[\\/]/)));
  const delta = relative(home, path);
  if (!delta || delta === '..' || delta.startsWith(`..${sep}`) || isAbsolute(delta)) {
    throw new Error('Evidence file is outside its authorized root');
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024 * 1024) {
    throw new Error('Evidence must be a nonempty regular file of at most 64 MiB');
  }
  const bytes = readFileSync(path);
  if (hash(bytes) !== file.sha256) throw new Error('Evidence hash is stale');
  return bytes;
}

function validMedia(bytes, kind) {
  if (kind === 'image') {
    return (bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0) ||
      (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) ||
      (bytes.length > 10 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString()) &&
        bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0) ||
      (bytes.length > 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP');
  }
  return kind === 'video' && ((bytes.length > 12 && bytes.subarray(4, 8).toString() === 'ftyp') ||
    (bytes.length > 4 && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))));
}

function hostedUrl(value, host) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host && !url.username && !url.password &&
      !url.port && !url.search && !url.hash && /^\/user-attachments\/assets\/[a-z0-9-]+$/i.test(url.pathname);
  } catch { return false; }
}

function publicationUrl(value, target) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === target.host && !url.username && !url.password &&
      !url.port && !url.search && url.pathname === `/${target.repository}/pull/${target.pr}` &&
      /^#issuecomment-[1-9][0-9]*$/.test(url.hash);
  } catch { return false; }
}

function mediaMarkdown(body) {
  const withoutHidden = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  let fence = null;
  return withoutHidden.split(/\r?\n/).map((source) => {
    const line = source.replace(/^(?: {0,3}>[ \t]?)+/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = null;
      }
      return '';
    }
    if (marker) {
      fence = { character: marker[1][0], length: marker[1].length };
      return '';
    }
    if (/^(?: {4}|\t)/.test(line)) return '';
    return line;
  }).join('\n').replace(/(`+)[\s\S]*?\1/g, '');
}

export function checkProof(proof, { root, artifacts, headSha, baseSha, phase = 'captured',
  remote, login } = {}) {
  const issues = [];
  let stale = false;
  const fail = (message) => issues.push(message);
  const result = () => ({
    status: issues.length ? (stale ? 'stale' : 'blocked') :
      proof.purpose === 'prototype' ? 'prototype' : phase === 'published' ? 'proven' : 'captured',
    issues, independentlyVerified: false,
    assurance: 'Checks evidence integrity and publication, not the truth or completeness of agent observations.',
  });
  if (!object(proof) || proof.version !== 1 || !['delivery', 'prototype'].includes(proof.purpose) ||
    !validTarget(proof.target) || !text(proof.ask) || !['ui', 'non-ui'].includes(proof.surface) ||
    !list(proof.inputs) || !proof.inputs.length || !list(proof.checks) || !proof.checks.length ||
    !list(proof.acceptance) || !proof.acceptance.length || !list(proof.assets) ||
    !list(proof.limits) || proof.limits.some((limit) => !text(limit)) ||
    !['captured', 'published'].includes(phase)) {
    return { status: 'blocked', issues: ['Invalid or incomplete proof record'], independentlyVerified: false };
  }
  if (!sha(headSha) || !sha(baseSha) || proof.target.headSha !== headSha || proof.target.baseSha !== baseSha) {
    stale = true;
    fail('Recorded candidate does not match the verified head/base');
  }
  const read = (home, file, label) => {
    try { return evidenceFile(home, file); } catch (error) {
      if (error.message === 'Evidence hash is stale') stale = true;
      fail(`${label}: ${error.message}`);
      return null;
    }
  };
  const inputPaths = new Set();
  for (const input of proof.inputs) {
    read(root, input, 'Input');
    if (inputPaths.has(input?.path)) fail('Duplicate input path');
    inputPaths.add(input?.path);
  }
  const checks = new Map();
  for (const check of proof.checks) {
    if (!object(check) || !id(check.id) || checks.has(check.id) ||
      !['command', 'evaluation'].includes(check.kind) || !levels.has(check.level) ||
      !text(check.summary) || !text(check.method) || !['pass', 'fail', 'blocked'].includes(check.status)) {
      fail('Invalid or duplicate check');
      continue;
    }
    checks.set(check.id, check);
    read(artifacts, check.evidence, `Check ${check.id}`);
    if (check.status !== 'pass') fail(`Check ${check.id} has not passed`);
    if (['sampled', 'bounded', 'exhaustive'].includes(check.level) && !text(check.bounds)) {
      fail(`Check ${check.id} needs its tested bounds/sampling domain`);
    }
  }
  const assets = new Map();
  for (const asset of proof.assets) {
    if (!object(asset) || !id(asset.id) || assets.has(asset.id) ||
      !['image', 'video'].includes(asset.kind) || !text(asset.caption)) {
      fail('Invalid or duplicate asset');
      continue;
    }
    assets.set(asset.id, asset);
    const bytes = read(artifacts, asset.file, `Asset ${asset.id}`);
    if (bytes && !validMedia(bytes, asset.kind)) fail(`Asset ${asset.id} is not supported media`);
    if (phase === 'published' && !hostedUrl(asset.url, proof.target.host)) {
      fail(`Asset ${asset.id} needs a canonical same-host GitHub attachment URL`);
    }
  }
  const acceptanceIds = new Set();
  for (const item of proof.acceptance) {
    if (!object(item) || !id(item.id) || acceptanceIds.has(item.id) ||
      !text(item.criterion) || !text(item.expected) || !text(item.observed) ||
      !['pass', 'fail', 'blocked'].includes(item.status) || !list(item.checks) || !item.checks.length ||
      !list(item.assets) || !['ui', 'non-ui'].includes(item.surface)) {
      fail('Invalid or incomplete acceptance criterion');
      continue;
    }
    acceptanceIds.add(item.id);
    if (item.status !== 'pass') fail(`Acceptance ${item.id} has not passed`);
    if (item.checks.some((key) => !checks.has(key)) || item.assets.some((key) => !assets.has(key))) {
      fail(`Acceptance ${item.id} references missing checks/assets`);
    }
    if (item.surface === 'ui' && (!item.assets.length ||
      !item.checks.some((key) => checks.has(key) && checks.get(key).level !== 'inspection'))) {
      fail(`UI acceptance ${item.id} needs media and an exercised behavior check`);
    }
  }
  if (proof.surface === 'ui' && !proof.acceptance.some((item) => item?.surface === 'ui')) {
    fail('UI proof has no UI acceptance criterion');
  }
  if (issues.length) return result();
  if (phase === 'published') {
    if (!object(proof.publication) || !publicationUrl(proof.publication.url, proof.target) ||
      !digest(proof.publication.bodySha256) || !object(remote) || !object(remote.pr) ||
      !object(remote.comment) || !text(login)) {
      fail('Missing or invalid exact-comment publication receipt');
      return result();
    }
    const { pr, comment } = remote;
    if (pr.head?.sha !== headSha || pr.base?.sha !== baseSha) {
      stale = true;
      fail('PR moved since evidence was recorded');
    }
    if (pr.number !== proof.target.pr || pr.base?.repo?.full_name !== proof.target.repository ||
      !['open', 'closed'].includes(pr.state) || comment.html_url !== proof.publication.url ||
      !Number.isSafeInteger(comment.id) || !proof.publication.url.endsWith(`#issuecomment-${comment.id}`) ||
      comment.user?.login !== login || typeof comment.body !== 'string') {
      fail('Comment does not belong to the exact authorized PR/identity');
      return result();
    }
    if (hash(Buffer.from(comment.body)) !== proof.publication.bodySha256) fail('Published body changed');
    if (!comment.body.includes(headSha) || !comment.body.includes(baseSha) || !comment.body.includes(proof.ask) ||
      proof.acceptance.some((item) => !comment.body.includes(item.criterion) ||
        !comment.body.includes(item.expected) || !comment.body.includes(item.observed)) ||
      proof.limits.some((limit) => !comment.body.includes(limit))) {
      fail('Comment omits recorded candidate, acceptance results or limitations');
    }
    if (proof.purpose === 'prototype' && !/\bprototype\b/i.test(comment.body)) {
      fail('Prototype publication must be visibly labeled');
    }
    if (/(?:file:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1)|[a-z]:\\|!\[[^\]]*\]\((?!https:\/\/))/i.test(comment.body)) {
      fail('Comment contains local or unsupported media references');
    }
    const markdown = mediaMarkdown(comment.body);
    for (const asset of assets.values()) {
      if (!hostedUrl(asset.url, proof.target.host)) continue;
      if (!Array.isArray(remote.media) ||
        !remote.media.some((item) => item.id === asset.id && item.sha256 === asset.file.sha256)) {
        fail(`Asset ${asset.id} hosted bytes do not match the captured file`);
      }
      const escaped = asset.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const present = asset.kind === 'image' ?
        new RegExp(`(?<!\\\\)!\\[[^\\]]+\\]\\(${escaped}\\)`).test(markdown) :
        markdown.split(/\n\s*\n/).some((paragraph) => paragraph.trim() === asset.url);
      if (!present) fail(`Asset ${asset.id} is missing or incorrectly embedded`);
    }
  }
  return result();
}

export function verifyPublished(proof, execute = execFileSync) {
  if (!validTarget(proof?.target) || !publicationUrl(proof?.publication?.url, proof.target) ||
    !list(proof.assets) || proof.assets.some((asset) => !object(asset) || !id(asset.id) ||
      !hostedUrl(asset.url, proof.target.host))) {
    throw new Error('Invalid publication destination');
  }
  const { host, repository, pr } = proof.target;
  const commentId = new URL(proof.publication.url).hash.slice('#issuecomment-'.length);
  const read = (endpoint) => JSON.parse(execute('gh',
    ['api', '--hostname', host, '--method', 'GET', endpoint],
    { encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  const identity = read('user').login;
  const comment = read(`repos/${repository}/issues/comments/${commentId}`);
  const candidate = read(`repos/${repository}/pulls/${pr}`);
  const media = proof.assets.map((asset) => ({
    id: asset.id,
    sha256: hash(execute('gh', ['api', '--hostname', host, '--method', 'GET', asset.url],
      { timeout: 15_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })),
  }));
  if (read('user').login !== identity) throw new Error('Publication identity changed');
  return { login: identity, remote: { comment, pr: candidate, media } };
}

function main() {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      root: { type: 'string' }, artifacts: { type: 'string' }, published: { type: 'boolean', default: false },
    } });
    if (positionals.length !== 1 || !values.root || !values.artifacts) {
      throw new Error('Usage: node check-proof.mjs <proof.json> --root <checkout> --artifacts <evidence-directory> [--published]');
    }
    const root = realpathSync(values.root);
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
      timeout: 10_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const headSha = git(['rev-parse', 'HEAD']);
    if (git(['status', '--porcelain', '--untracked-files=all'])) throw new Error('Proof checkout is not clean');
    if (lstatSync(positionals[0]).size > 1024 * 1024) throw new Error('Proof record exceeds 1 MiB');
    const proof = JSON.parse(readFileSync(positionals[0], 'utf8'));
    if (!validTarget(proof?.target)) throw new Error('Invalid target');
    const baseSha = git(['rev-parse', `${proof.target.baseSha}^{commit}`]);
    const options = { root, artifacts: values.artifacts, headSha, baseSha };
    const captured = checkProof(proof, options);
    let result = captured;
    if (values.published && !captured.issues.length) {
      result = checkProof(proof, { ...options, phase: 'published', ...verifyPublished(proof) });
    }
    if (git(['rev-parse', 'HEAD']) !== headSha || git(['status', '--porcelain', '--untracked-files=all'])) {
      result = { status: 'stale', issues: ['Checkout changed during verification'], independentlyVerified: false };
    }
    console.log(JSON.stringify(result));
    if (result.issues.length) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ status: 'blocked', issues: ['Cannot verify proof: check arguments, evidence, Git state and GitHub read access.'], independentlyVerified: false }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
