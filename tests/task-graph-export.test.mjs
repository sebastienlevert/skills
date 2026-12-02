import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTaskfile } from '../tools/task-graph/parse.mjs';
import { toDot, toGantt, toJson, toPlan, toTaskfile } from '../tools/task-graph/export.mjs';

const task = (name, deps = [], extra = {}) => ({ name, deps, inputs: [], outputs: [], cmd: '', duration: 1,
  priority: 0, tags: [], ...extra });
const small = [task('b', ['a'], { duration: 2 }), task('a', [], { duration: 3 }), task('c', ['b', 'a'])];

test('DOT output sorts nodes by name and edges by dependent, then dependency', () => {
  assert.equal(toDot(small), [
    'digraph tasks {',
    '  rankdir=LR;',
    '  node [shape=box];',
    '  "a" [label="a (3)"];',
    '  "b" [label="b (2)"];',
    '  "c" [label="c (1)"];',
    '  "a" -> "b";',
    '  "a" -> "c";',
    '  "b" -> "c";',
    '}',
    '',
  ].join('\n'));
});

test('DOT output highlights critical nodes and the edges between consecutive critical entries', () => {
  assert.equal(toDot(small, { critical: ['a', 'b', 'c'] }), [
    'digraph tasks {',
    '  rankdir=LR;',
    '  node [shape=box];',
    '  "a" [label="a (3)", color=red];',
    '  "b" [label="b (2)", color=red];',
    '  "c" [label="c (1)", color=red];',
    '  "a" -> "b" [color=red];',
    '  "a" -> "c";',
    '  "b" -> "c" [color=red];',
    '}',
    '',
  ].join('\n'));
  // DOT does not need an acyclic graph.
  assert.equal(toDot([task('a', ['b']), task('b', ['a'])]).split('\n').slice(5, 7).join('\n'),
    '  "b" -> "a";\n  "a" -> "b";');
});

test('JSON plans list tasks in topological order with stages and sorted dependents', () => {
  const tasks = [
    task('d', ['c', 'b'], { tags: ['ship'] }),
    task('b', ['a'], { duration: 2 }),
    task('c', ['a'], { duration: 4, priority: 1 }),
    task('a', [], { duration: 3, cmd: 'make a', inputs: ['src/**'], outputs: ['out/a'] }),
    task('e', [], { priority: -1 }),
  ];
  // Order: {a 0, e -1} -> a; {b 0, c 1, e} -> c; {b, e} -> b; {d 0, e -1} -> d; e.
  // Stages: a, e at 0; b, c at 1; d at 2.
  const entry = (name, deps, dependents, extra = {}) => ({ name, deps, dependents, duration: 1, priority: 0, tags: [],
    cmd: '', inputs: [], outputs: [], ...extra });
  const expected = {
    version: 1,
    order: ['a', 'c', 'b', 'd', 'e'],
    stages: [['a', 'e'], ['b', 'c'], ['d']],
    tasks: [
      entry('a', [], ['b', 'c'], { duration: 3, cmd: 'make a', inputs: ['src/**'], outputs: ['out/a'] }),
      entry('c', ['a'], ['d'], { duration: 4, priority: 1 }),
      entry('b', ['a'], ['d'], { duration: 2 }),
      entry('d', ['c', 'b'], [], { tags: ['ship'] }),
      entry('e', [], [], { priority: -1 }),
    ],
  };
  assert.deepEqual(toPlan(tasks), expected);
  const json = toJson(tasks);
  assert.equal(json, `${JSON.stringify(expected, null, 2)}\n`);
  assert.ok(json.startsWith('{\n  "version": 1,\n  "order": [\n    "a",\n'));
});

test('JSON plans require an acyclic graph', () => {
  assert.throws(() => toPlan([task('b', ['a']), task('a', ['b'])]), { message: 'dependency cycle a -> b -> a' });
});

test('Gantt rows pad names and workers and draw one character per time unit', () => {
  const job = (name, worker, start, end) => ({ task: name, worker, start, end });
  assert.equal(toGantt({ workers: 2, skipped: [], makespan: 8,
    timeline: [job('a', 1, 0, 3), job('c', 1, 3, 7), job('b', 2, 3, 5), job('d', 1, 7, 8)] }),
  'a w1 |###.....|\nc w1 |...####.|\nb w2 |...##...|\nd w1 |.......#|\n');
  assert.equal(toGantt({ workers: 10, skipped: [], makespan: 3, timeline: [job('build', 10, 0, 2), job('t', 2, 1, 3)] }),
    'build w10 |##.|\nt     w2  |.##|\n');
  assert.equal(toGantt({ workers: 1, skipped: ['a'], makespan: 0, timeline: [] }), '');
  // Failed tasks are drawn with x instead of #.
  assert.equal(toGantt({ workers: 2, skipped: [], failed: ['b'], cancelled: ['d'], makespan: 7,
    timeline: [job('a', 1, 0, 3), job('c', 1, 3, 7), job('b', 2, 3, 5)] }),
  'a w1 |###....|\nc w1 |...####|\nb w2 |...xx..|\n');
});

test('toTaskfile writes a canonical Taskfile that parses back to the same document', () => {
  const doc = { vars: { zeta: '$HOME', alpha: 'a', empty: '' }, tasks: [
    task('build', ['gen'], { tags: ['web'], cmd: 'echo $PATH a', priority: 2, inputs: ['src/{a,b}.c', 'x'] }),
    task('gen'),
    task('pack', ['build'], { duration: 3, outputs: ['out/${v}.tgz'], priority: -1 }),
  ] };
  const text = [
    '[vars]', 'alpha = a', 'empty =', 'zeta = $$HOME', '',
    '[task build]', 'deps = gen', 'inputs = src/{a,b}.c, x', 'cmd = echo $$PATH a', 'priority = 2', 'tags = web', '',
    '[task gen]', '',
    '[task pack]', 'deps = build', 'outputs = out/$${v}.tgz', 'duration = 3', 'priority = -1', '',
  ].join('\n');
  assert.equal(toTaskfile(doc), text);
  assert.deepEqual(parseTaskfile(text), doc);
  assert.equal(toTaskfile({ tasks: [task('a')] }), '[task a]\n');
});

test('Taskfile round-trips preserve representable interpolation padding and large integer fields', () => {
  for (const value of [' leading', 'trailing ', ' $$ ']) {
    const doc = parseTaskfile('[vars]\ne =\n[task a]\ncmd = ${e}' + value + '${e}\n' +
      'duration = 1000000000000000000000\npriority = -1000000000000000000000\n');
    assert.deepEqual(parseTaskfile(toTaskfile(doc)), doc);
  }
});
