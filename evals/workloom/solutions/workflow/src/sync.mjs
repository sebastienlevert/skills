import { spawnSync } from 'node:child_process';

export function syncTarget(repo, targetSha) {
  if (typeof repo !== 'string' || !/^[0-9a-f]{40}$/.test(targetSha)) {
    throw new Error('Invalid integration request');
  }
  const git = (...args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 10000 });
    if (result.error || result.status === null) throw new Error('Git unavailable');
    return result;
  };
  const head = git('rev-parse', 'HEAD');
  const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  const status = git('status', '--porcelain=v1', '--untracked-files=all');
  if (head.status || branch.status || status.status) throw new Error('Invalid repository');
  const headSha = head.stdout.trim();
  if (status.stdout || git('rev-parse', '--verify', 'MERGE_HEAD').status === 0 ||
      git('rev-parse', '--verify', 'CHERRY_PICK_HEAD').status === 0) {
    return { status: 'blocked', headSha, targetSha };
  }
  if (git('cat-file', '-e', `${targetSha}^{commit}`).status) throw new Error('Invalid target');
  const ancestry = git('merge-base', '--is-ancestor', targetSha, 'HEAD');
  if (ancestry.status === 0) return { status: 'unchanged', headSha, targetSha };
  if (ancestry.status !== 1) throw new Error('Unknown ancestry');
  const merged = git('merge', '--no-ff', '-m', 'Integrate benchmark target', targetSha);
  if (merged.status) {
    if (git('rev-parse', '--verify', 'MERGE_HEAD').status === 0) {
      return { status: 'conflict', headSha, targetSha };
    }
    throw new Error('Merge failed without an owned checkpoint');
  }
  return { status: 'synced', headSha: git('rev-parse', 'HEAD').stdout.trim(), targetSha };
}
