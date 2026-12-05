import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const start = '<!-- workloom:start -->';
const end = '<!-- workloom:end -->';
const legacyStart = '<!-- personal-toolkit:start -->';
const legacyEnd = '<!-- personal-toolkit:end -->';
const template = readFileSync(new URL('../assets/AGENTS.md', import.meta.url), 'utf8').trimEnd();
const repoStart = '<!-- workloom:repo:start -->';
const repoEnd = '<!-- workloom:repo:end -->';
const repoTemplate = readFileSync(new URL('../assets/AGENTS.repo.md', import.meta.url), 'utf8').trimEnd();

function render(existing) {
  const bom = existing.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = existing.slice(bom.length);
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  const block = template.replace(/\r?\n/g, newline);
  const starts = [...body.matchAll(/^<!-- (workloom|personal-toolkit):start -->(?=\r?$)/gm)];
  const ends = [...body.matchAll(/^<!-- (workloom|personal-toolkit):end -->(?=\r?$)/gm)];
  if (![start, end, legacyStart, legacyEnd].some((marker) => body.includes(marker))) {
    return `${bom}${block}${newline}${body ? newline + body : ''}`;
  }
  if (starts.length !== 1 || ends.length !== 1 || starts[0].index >= ends[0].index
    || starts[0][1] !== ends[0][1]
    || [start, end, legacyStart, legacyEnd].reduce((count, marker) => count + body.split(marker).length - 1, 0) !== 2) {
    throw new Error('AGENTS.md has malformed or duplicate Workloom/legacy markers; preserve it and resolve manually.');
  }
  return bom + body.slice(0, starts[0].index) + block + body.slice(ends[0].index + ends[0][0].length);
}

function renderRepository(existing) {
  const bom = existing.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = existing.slice(bom.length);
  if (body.includes(repoStart) || body.includes(repoEnd)) {
    const starts = [...body.matchAll(/^<!-- workloom:repo:start -->(?=\r?$)/gm)];
    const ends = [...body.matchAll(/^<!-- workloom:repo:end -->(?=\r?$)/gm)];
    if (starts.length !== 1 || ends.length !== 1 || starts[0].index >= ends[0].index
      || body.split(repoStart).length !== 2 || body.split(repoEnd).length !== 2) {
      throw new Error('AGENTS.md has malformed or duplicate repository markers; preserve it and resolve manually.');
    }
    return existing;
  }
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  const separator = body ? newline + (body.endsWith('\n') ? '' : newline) : '';
  return `${existing}${separator}${repoTemplate.replace(/\r?\n/g, newline)}${newline}`;
}

function verifyRepositoryRoot(target) {
  let root;
  try {
    root = execFileSync('git', ['-C', target, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('Repo mode requires a verifiable non-bare Git checkout root; no changes were made.');
  }
  const canonical = (path) => {
    const value = realpathSync(path);
    return process.platform === 'win32' ? value.toLowerCase() : value;
  };
  if (!isAbsolute(root) || canonical(root) !== canonical(target)) {
    throw new Error('Repo mode must target the Git checkout root, not a nested directory; no changes were made.');
  }
}

export function initializeToolkit(directory, { dryRun = false, repo = false } = {}) {
  if (!directory || !isAbsolute(directory)) {
    throw new Error('Specify an absolute existing target directory; no implicit workspace is selected.');
  }
  const target = resolve(directory);
  if (!lstatSync(target).isDirectory()) {
    throw new Error('The target must be an existing directory, not a file or symlink.');
  }
  if (repo) verifyRepositoryRoot(target);
  const path = join(target, 'AGENTS.md');
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) {
    throw new Error('AGENTS.md must be a regular file, not a directory or symlink.');
  }
  const original = entry ? readFileSync(path) : Buffer.alloc(0);
  if (!isUtf8(original) || original.includes(0)) {
    throw new Error('AGENTS.md must be UTF-8 text; no changes were made.');
  }
  const next = (repo ? renderRepository : render)(original.toString('utf8'));
  const changed = !original.equals(Buffer.from(next, 'utf8'));
  if (!changed || dryRun) return { path, changed, created: !entry };

  if (!entry) {
    writeFileSync(path, next, { encoding: 'utf8', flag: 'wx' });
  } else {
    const temporary = join(target, `.AGENTS.md.workloom-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, next, { encoding: 'utf8', flag: 'wx', mode: entry.mode & 0o777 });
      const current = lstatSync(path, { throwIfNoEntry: false });
      if (!current?.isFile() || !readFileSync(path).equals(original)) {
        throw new Error('AGENTS.md changed during initialization; retry after reviewing the current file.');
      }
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return { path, changed, created: !entry };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const repo = args.includes('--repo');
    const targets = args.filter((arg) => !['--dry-run', '--repo'].includes(arg));
    if (targets.length !== 1 || targets[0].startsWith('--')
      || args.length !== targets.length + Number(dryRun) + Number(repo)) {
      throw new Error('Usage: node init-toolkit.mjs <absolute-existing-directory> [--repo] [--dry-run]');
    }
    const result = initializeToolkit(targets[0], { dryRun, repo });
    const action = result.changed ? (result.created ? 'create' : repo ? 'append' : 'update') : 'leave unchanged';
    console.log(`${dryRun ? 'Would' : 'Completed:'} ${action} ${result.path}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
