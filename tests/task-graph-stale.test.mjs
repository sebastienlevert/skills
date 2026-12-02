import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { affected, buildCache, classify, formatStatus, matchFiles, parseCache, parseManifest, rootCauses,
  taskDigests } from '../tools/task-graph/stale.mjs';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const task = (name, deps = [], extra = {}) => ({ name, deps, inputs: [], outputs: [], cmd: '', duration: 1,
  priority: 0, tags: [], ...extra });
const stale = (name, reason, via = []) => ({ task: name, status: 'stale', reason, via });
const fresh = (name) => ({ task: name, status: 'up-to-date', reason: null, via: [] });

test('manifests use the sha256sum layout with normalized paths and exact errors', () => {
  assert.deepEqual(parseManifest('\uFEFF# files\r\naaa  src/a.js\r\n\r\n  bbb\t.\\docs\\read me.md  \r\n'),
    { 'src/a.js': 'aaa', 'docs/read me.md': 'bbb' });
  assert.throws(() => parseManifest('aaa\n'), { message: "manifest line 1: expected '<hash> <path>'" });
  assert.throws(() => parseManifest('h ./\n'), { message: "manifest line 1: expected '<hash> <path>'" });
  assert.throws(() => parseManifest('# c\nh1 x\nh2 ./x\n'), { message: "manifest line 3: duplicate path 'x'" });
  assert.deepEqual(parseManifest('h1 __proto__\nh2 constructor\n'),
    Object.fromEntries([['__proto__', 'h1'], ['constructor', 'h2']]));
  assert.throws(() => parseManifest('h1 __proto__\nh2 ./__proto__\n'),
    { message: "manifest line 2: duplicate path '__proto__'" });
});

test('caches must be version 1 objects with string digests', () => {
  const valid = { version: 1, tasks: { a: { inputs: 'i', outputs: 'o' } } };
  assert.deepEqual(parseCache(JSON.stringify(valid)), valid);
  for (const [text, message] of [
    ['{', 'invalid cache: not JSON'],
    ['[]', 'invalid cache: expected version 1'],
    ['{"version":2,"tasks":{}}', 'invalid cache: expected version 1'],
    ['{"version":1}', 'invalid cache: tasks must be an object'],
    ['{"version":1,"tasks":{"a":{"inputs":"x"}}}', "invalid cache: entry 'a' needs string inputs and outputs"],
  ]) {
    assert.throws(() => parseCache(text), { message }, text);
  }
});

test('digests hash the command and the sorted matched files exactly as documented', () => {
  const files = { 'src/b.c': '22', 'src/a.c': '11', 'src/skip.c': '33', 'bin/app': '99', 'src/sub/c.c': '44' };
  const app = task('app', [], { cmd: 'cc -O2', inputs: ['src/*.c', '!src/skip.c'], outputs: ['bin/app'] });
  assert.deepEqual(matchFiles(app, files), { inputs: ['src/a.c', 'src/b.c'], outputs: ['bin/app'] });
  assert.deepEqual(taskDigests(app, files),
    { inputs: sha('cmd cc -O2\n11 src/a.c\n22 src/b.c\n'), outputs: sha('99 bin/app\n') });
  assert.deepEqual(taskDigests(task('empty'), files), { inputs: sha('cmd \n'),
    outputs: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
  const cache = buildCache([task('b'), app], files);
  assert.deepEqual(Object.keys(cache.tasks), ['app', 'b']);
  assert.deepEqual(cache, { version: 1, tasks: { app: taskDigests(app, files), b: taskDigests(task('b'), files) } });
});

test('own reasons apply in precedence order: missing cache, inputs, missing outputs, changed outputs', () => {
  const files = { 'src/a.c': 'h1', 'bin/a': 'o1' };
  const base = { cmd: 'cc', inputs: ['src/*.c'] };
  const tasks = [
    task('fresh', [], { ...base, outputs: ['bin/a'] }),
    task('nocache', [], base),
    task('inputs', [], { ...base, outputs: ['bin/missing'] }),
    // bin/none matches nothing; the negated pattern never counts as missing.
    task('missing', [], { ...base, outputs: ['bin/a', 'bin/none', '!bin/a'] }),
    task('changed', [], { ...base, outputs: ['bin/*'] }),
  ];
  const cache = buildCache(tasks, files);
  delete cache.tasks.nocache;
  cache.tasks.inputs = { inputs: 'old', outputs: 'old' };
  cache.tasks.changed.outputs = 'old';
  cache.tasks.ghost = { inputs: 'x', outputs: 'y' };
  // No dependencies and equal priorities, so the order is by name.
  assert.deepEqual(classify(tasks, files, cache), [
    stale('changed', 'outputs-changed'),
    fresh('fresh'),
    stale('inputs', 'inputs-changed'),
    stale('missing', 'outputs-missing'),
    stale('nocache', 'missing-cache'),
  ]);
  assert.deepEqual(classify([{ ...tasks[0], cmd: 'cc -g' }], files, cache), [stale('fresh', 'inputs-changed')]);
});

test('staleness propagates downstream and own reasons take precedence over dependency staleness', () => {
  const tasks = [task('a', [], { inputs: ['src/a'] }), task('b', ['a']), task('c', ['a']), task('d', ['c', 'b']),
    task('e', [], { inputs: ['src/e'] }), task('f', ['d'])];
  const files = { 'src/a': '1', 'src/e': '2' };
  const cache = buildCache(tasks, files);
  const changed = { ...files, 'src/a': '9' };
  // Order: ready {a, e} -> a; {b, c, e} -> b; {c, e} -> c; {d, e} -> d; {e, f} -> e; f.
  const results = classify(tasks, changed, cache);
  assert.deepEqual(results, [
    stale('a', 'inputs-changed'), stale('b', 'dependency-stale', ['a']), stale('c', 'dependency-stale', ['a']),
    stale('d', 'dependency-stale', ['b', 'c']), fresh('e'), stale('f', 'dependency-stale', ['d']),
  ]);
  assert.deepEqual(results.map(formatStatus), ['stale inputs-changed', 'stale dependency-stale via a',
    'stale dependency-stale via a', 'stale dependency-stale via b, c', 'up-to-date', 'stale dependency-stale via d']);
  assert.deepEqual(rootCauses(results, 'f'), [stale('a', 'inputs-changed')]);
  delete cache.tasks.d;
  const again = classify(tasks, changed, cache);
  assert.deepEqual(again.slice(3), [stale('d', 'missing-cache'), fresh('e'), stale('f', 'dependency-stale', ['d'])]);
  // d now has its own reason, so tracing f stops at d instead of reaching a.
  assert.deepEqual(rootCauses(again, 'f'), [stale('d', 'missing-cache')]);
});

test('affected reports tasks whose inputs match changed paths and everything downstream, in topological order', () => {
  const tasks = [
    task('gen', [], { inputs: ['schema/*.graphql'] }),
    task('lib', [], { inputs: ['src/lib/**'] }),
    task('app', ['gen', 'lib'], { inputs: ['src/app/**', '!src/app/**/*.md'] }),
    task('docs', [], { inputs: ['docs/**', 'src/**/*.md'] }),
    task('pack', ['app']),
  ];
  // Order: ready {gen, lib, docs} -> docs, gen, lib; then app; then pack. README.md is excluded from app's inputs.
  const changed = ['src\\lib\\a.ts', './src/app/README.md', 'other.txt'];
  assert.deepEqual(affected(tasks, changed), [
    { task: 'docs', files: ['src/app/README.md'], via: [] },
    { task: 'lib', files: ['src/lib/a.ts'], via: [] },
    { task: 'app', files: [], via: ['lib'] },
    { task: 'pack', files: [], via: ['app'] },
  ]);
  assert.deepEqual(affected(tasks, [...changed, 'src/app/main.ts'])[2],
    { task: 'app', files: ['src/app/main.ts'], via: ['lib'] });
  assert.deepEqual(affected(tasks, ['README.md']), []);
});

test('rootCauses follows via links to every stale task with its own reason, sorted by name', () => {
  const results = [stale('y', 'missing-cache'), stale('x', 'inputs-changed'), fresh('v'),
    stale('z', 'dependency-stale', ['x', 'y']), stale('q', 'dependency-stale', ['x']),
    stale('w', 'dependency-stale', ['q', 'z'])];
  // w -> q -> x and w -> z -> x, y: x is reported once.
  assert.deepEqual(rootCauses(results, 'w'), [stale('x', 'inputs-changed'), stale('y', 'missing-cache')]);
  assert.deepEqual(rootCauses(results, 'x'), [stale('x', 'inputs-changed')]);
  assert.deepEqual(rootCauses(results, 'v'), []);
});

test('a freshly built cache is up to date regardless of manifest order or path spelling', () => {
  const tasks = [task('a', [], { cmd: 'x', inputs: ['src/**'], outputs: ['out/*'] }), task('b', ['a'])];
  const files = parseManifest('1 src/a\n2 src/sub/b\n3 out/a\n');
  const cache = buildCache(tasks, files);
  assert.deepEqual(classify(tasks, files, cache), [fresh('a'), fresh('b')]);
  const respelled = parseManifest('3 ./out/a\n2 src\\sub\\b\n1 src/./a\n');
  assert.deepEqual(classify(tasks, respelled, cache), [fresh('a'), fresh('b')]);
  assert.deepEqual(classify(tasks, parseManifest('1 src/a\n2 src/sub/b\n'), cache),
    [stale('a', 'outputs-missing'), stale('b', 'dependency-stale', ['a'])]);
});
