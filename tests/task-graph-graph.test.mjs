import assert from 'node:assert/strict';
import test from 'node:test';
import { dependentsOf, findCycle, selectTargets, stages, summarize, topoOrder, upstreamOf, validateGraph }
  from '../tools/task-graph/graph.mjs';

const task = (name, deps = [], extra = {}) => ({ name, deps, inputs: [], outputs: [], cmd: '', duration: 1,
  priority: 0, tags: [], ...extra });
const names = (tasks) => tasks.map((entry) => entry.name);
const project = [
  task('app', ['lib', 'assets']),
  task('lib', ['core']),
  task('core'),
  task('assets'),
  task('docs', [], { tags: ['release'] }),
  task('tests', ['lib'], { tags: ['ci', 'release'] }),
];

test('validateGraph reports self, unknown and repeated dependencies in order', () => {
  const tasks = [task('a', ['a', 'b', 'zz', 'b', 'zz', 'a']), task('b'), task('c', ['b', 'c'])];
  assert.deepEqual(validateGraph(tasks), [
    "task 'a' depends on itself",
    "task 'a' depends on unknown task 'zz'",
    "task 'a' lists dependency 'b' more than once",
    "task 'a' lists dependency 'zz' more than once",
    "task 'a' lists dependency 'a' more than once",
    "task 'c' depends on itself",
  ]);
  assert.deepEqual(validateGraph(project), []);
});

test('findCycle returns the first cycle of a sorted depth-first walk, rotated to its smallest name', () => {
  // Walk a (done), then b -> c; c's sorted deps are a (done) and d; d -> b closes b, c, d.
  // The e <-> f cycle is never reached because the first cycle wins.
  const tasks = [task('d', ['b']), task('b', ['c']), task('c', ['d', 'a']), task('a'), task('f', ['e']),
    task('e', ['f'])];
  assert.deepEqual(findCycle(tasks), ['b', 'c', 'd', 'b']);
  // a -> x -> b -> x closes [x, b], which rotates to start at b.
  assert.deepEqual(findCycle([task('a', ['x']), task('x', ['b']), task('b', ['x'])]), ['b', 'x', 'b']);
  assert.deepEqual(findCycle([task('a', ['a'])]), ['a', 'a']);
  assert.equal(findCycle([task('a', ['ghost']), task('b', ['a'])]), null);
  assert.equal(findCycle(project), null);
});

test('topoOrder emits the ready task with the highest priority, then the smallest name', () => {
  const diamond = (extra = {}) => [task('d', ['b', 'c'], extra.d), task('c', ['a'], extra.c), task('b', ['a'], extra.b),
    task('a', [], extra.a), task('e', [], extra.e)];
  // Ready {a, e} -> a; {b, c, e} -> b; {c, e} -> c; {d, e} -> d; then e.
  assert.deepEqual(topoOrder(diamond()), ['a', 'b', 'c', 'd', 'e']);
  // c (5) jumps ahead of b once a is done; e (-1) loses every tie with priority 0.
  assert.deepEqual(topoOrder(diamond({ c: { priority: 5 }, e: { priority: -1 } })), ['a', 'c', 'b', 'd', 'e']);
  // Priority never propagates: d (10) still waits for b and c; e (3) wins the first choice.
  assert.deepEqual(topoOrder(diamond({ d: { priority: 10 } })), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(topoOrder(diamond({ e: { priority: 3 } })), ['e', 'a', 'b', 'c', 'd']);
  // Ordinal comparison: uppercase sorts before lowercase and "b10" before "b9".
  assert.deepEqual(topoOrder([task('b9'), task('alpha'), task('b10'), task('Zed')]), ['Zed', 'alpha', 'b10', 'b9']);
});

test('topoOrder throws the canonical cycle', () => {
  assert.throws(() => topoOrder([task('a', ['b']), task('b', ['a']), task('c')]),
    { message: 'dependency cycle a -> b -> a' });
});

test('selectTargets keeps targets, tag matches and transitive dependencies in original order', () => {
  assert.deepEqual(names(selectTargets(project, ['app'])), ['app', 'lib', 'core', 'assets']);
  assert.deepEqual(names(selectTargets(project, ['@ci', 'docs'])), ['lib', 'core', 'docs', 'tests']);
  assert.deepEqual(names(selectTargets(project, ['@release'])), ['lib', 'core', 'docs', 'tests']);
  assert.deepEqual(names(selectTargets(project, ['core', 'core'])), ['core']);
  assert.deepEqual(names(selectTargets(project, [])), names(project));
  assert.throws(() => selectTargets(project, ['app', 'nope']), { message: "unknown task 'nope'" });
  assert.throws(() => selectTargets(project, ['@x', 'nope']), { message: "no task has tag 'x'" });
});

test('dependents, upstream closures, stages and summaries', () => {
  assert.deepEqual(dependentsOf(project, 'lib'), ['app', 'tests']);
  assert.deepEqual(dependentsOf(project, 'app'), []);
  assert.deepEqual(upstreamOf(project, 'app'), ['assets', 'core', 'lib']);
  assert.deepEqual(upstreamOf(project, 'core'), []);
  // core, assets, docs: 0; lib: 1; app: 1 + max(lib 1, assets 0) = 2; tests: 1 + lib 1 = 2.
  assert.deepEqual(stages(project), [['assets', 'core', 'docs'], ['lib'], ['app', 'tests']]);
  // Edges 2 + 1 + 1; roots core, assets, docs; leaves app, docs, tests; widest stage has 3 tasks.
  assert.deepEqual(summarize(project), { tasks: 6, edges: 4, roots: 3, leaves: 3, stages: 3, width: 3 });
  // Stages [a, b, c], [d]: two stages, three wide.
  assert.deepEqual(summarize([task('a'), task('b'), task('c'), task('d', ['a'])]),
    { tasks: 4, edges: 1, roots: 3, leaves: 3, stages: 2, width: 3 });
  assert.deepEqual(summarize([task('solo')]), { tasks: 1, edges: 0, roots: 1, leaves: 1, stages: 1, width: 1 });
});
