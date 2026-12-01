import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskfileError, parseTaskfile } from '../tools/task-graph/parse.mjs';

const lines = (...rows) => rows.join('\n');
const defaults = { deps: [], inputs: [], outputs: [], cmd: '', duration: 1, priority: 0, tags: [] };

function errorsOf(text, options) {
  let errors;
  assert.throws(() => parseTaskfile(text, options), (error) => {
    errors = error.errors;
    return error instanceof TaskfileError && error.message === error.errors.join('\n');
  });
  return errors;
}

test('sections, comments, CRLF, BOM, defaults and brace-aware comma lists parse in file order', () => {
  const text = [
    '\uFEFF# build file',
    '; another comment',
    '[vars]',
    'src = src',
    '',
    '[task build]',
    'deps = gen, , lint ,',
    'inputs = ${src}/**/*.{ts,tsx}, ${src}/*.json',
    'outputs = dist/app.js',
    'cmd = node build.mjs --mode=prod # not a comment',
    'duration = 3',
    'priority = -2',
    'tags = web, release',
    '[ task gen ]',
    '[task lint]',
    '  cmd   =   eslint .  ',
  ].join('\r\n');
  assert.deepEqual(parseTaskfile(text), {
    vars: { src: 'src' },
    tasks: [
      { name: 'build', deps: ['gen', 'lint'], inputs: ['src/**/*.{ts,tsx}', 'src/*.json'], outputs: ['dist/app.js'],
        cmd: 'node build.mjs --mode=prod # not a comment', duration: 3, priority: -2, tags: ['web', 'release'] },
      { name: 'gen', ...defaults },
      { name: 'lint', ...defaults, cmd: 'eslint .' },
    ],
  });
});

test('variables resolve recursively, $$ escapes and substituted text is never rescanned', () => {
  const text = lines('[vars]', 'root = out', 'dist = ${root}/dist', 'price = $$5', 'literal = $${root}',
    '[task t]', 'cmd = echo ${price} ${literal} ${dist} $$${root}', 'outputs = ${dist}/a.js, ${literal}');
  const { vars, tasks } = parseTaskfile(text);
  assert.deepEqual(vars, { root: 'out', dist: 'out/dist', price: '$5', literal: '${root}' });
  // "$$${root}" is an escaped "$" followed by the value of root.
  assert.equal(tasks[0].cmd, 'echo $5 ${root} out/dist $out');
  assert.deepEqual(tasks[0].outputs, ['out/dist/a.js', '${root}']);
  // Overrides are verbatim: "${x}$" is neither interpolated nor a syntax error, and new names are added.
  const overridden = parseTaskfile(text, { vars: { root: '${x}$', extra: 'e' } });
  assert.deepEqual(overridden.vars, { root: '${x}$', dist: '${x}$/dist', price: '$5', literal: '${root}', extra: 'e' });
  assert.equal(overridden.tasks[0].cmd, 'echo $5 ${root} ${x}$/dist $${x}$');
});

test('values interpolate before lists split and before duration and priority are checked', () => {
  const text = lines('[vars]', 'checks = lint, test', '[task ci]', 'deps = ${checks}, build', 'inputs = src/{a,b}.c, ${pat}',
    '[task lint]', '[task test]', '[task build]', 'duration = ${n}', 'priority = ${p}');
  const { tasks } = parseTaskfile(text, { vars: { pat: '*.{h,hpp}', n: '4', p: '-3' } });
  assert.deepEqual(tasks[0].deps, ['lint', 'test', 'build']);
  assert.deepEqual(tasks[0].inputs, ['src/{a,b}.c', '*.{h,hpp}']);
  assert.deepEqual([tasks[3].duration, tasks[3].priority], [4, -3]);
  // Leading zeros, "-0" and "+1" are rejected at the line of the key.
  assert.deepEqual(errorsOf(text, { vars: { pat: 'x', n: '04', p: '-0' } }),
    ['line 9: duration must be a positive integer', 'line 10: priority must be an integer']);
  assert.deepEqual(errorsOf(text, { vars: { pat: 'x', n: '2', p: '+1' } }), ['line 10: priority must be an integer']);
});

test('an undefined reference is reported once at its source and overrides replace broken definitions', () => {
  const text = lines('[vars]', 'a = ${missing}', 'b = ${a}/x', '[task t]', 'cmd = ${b} ${a}');
  // b and the task only reference the broken variable a, so they add nothing.
  assert.deepEqual(errorsOf(text), ["line 2: undefined variable 'missing'"]);
  const fixed = parseTaskfile(text, { vars: { a: 'ok' } });
  assert.deepEqual(fixed.vars, { a: 'ok', b: 'ok/x' });
  assert.equal(fixed.tasks[0].cmd, 'ok/x ok');
  assert.deepEqual(parseTaskfile(text, { vars: { missing: 'm' } }).vars, { a: 'm', b: 'm/x', missing: 'm' });
});

test('variable cycles are reported once at the start of the walk that closes them', () => {
  const text = lines('[vars]', 'top = ${b}', 'a = ${b}', 'b = ${c}${a}', 'c = plain', 'self = x${self}',
    '[task t]', 'cmd = ${top} ${self} ${c}');
  // Walk: top -> b; b resolves c, then walks to a, whose reference to b (on the walk) closes b -> a -> b at line 4.
  // a, b and top are then broken and add nothing; self closes self -> self at line 6; the task adds nothing.
  assert.deepEqual(errorsOf(text), ['line 4: variable cycle b -> a -> b', 'line 6: variable cycle self -> self']);
  const broken = parseTaskfile(text, { vars: { a: 'A', self: 'S' } });
  assert.deepEqual(broken.vars, { top: 'plainA', a: 'A', b: 'plainA', c: 'plain', self: 'S' });
  assert.equal(broken.tasks[0].cmd, 'plainA S plain');
  // On one line, undefined variables come before cycles: x -> y -> x is closed while x still has ${nope} to scan.
  assert.deepEqual(errorsOf(lines('[vars]', 'x = ${y}${nope}', 'y = ${x}', '[task t]')),
    ["line 2: undefined variable 'nope'", 'line 2: variable cycle x -> y -> x']);
});

test('value syntax errors report only the first problem of each value', () => {
  const text = lines('[vars]', 'cost = 5$ and $x', 'open = ${name', 'bad = ${1x} ${also', 'empty = ${}',
    '[task t]', 'cmd = ${nope} ${nope} ${zip} ${nope}', 'tags = ${ok}, end$');
  assert.deepEqual(errorsOf(text), [
    "line 2: stray '$'",
    'line 3: unterminated variable reference',
    "line 4: invalid variable reference '${1x}'",
    "line 5: invalid variable reference '${}'",
    "line 7: undefined variable 'nope'",
    "line 7: undefined variable 'zip'",
    // The trailing "$" is a syntax error, so the undefined ${ok} on the same value is not reported.
    "line 8: stray '$'",
  ]);
});

test('structural problems are reported with line numbers and entries under bad headers are ignored', () => {
  const text = lines(
    'name = early', '[vars]', 'x-y = 1', 'x = 1', 'x = 2', '[task build]', 'deps = a', 'deps = b', 'colour = red',
    'duration = 0', 'priority = 1.5', 'just text', '[task build]', 'cmd = ignored ${nothing}', '[task bad name]',
    '[tasks]', '[task ok', 'orphan text', '[task]', '[task ok2]', 'duration = ${x}x');
  assert.deepEqual(errorsOf(text), [
    'line 1: entry outside a section',
    "line 3: invalid variable name 'x-y'",
    "line 5: duplicate variable 'x'",
    "line 8: duplicate key 'deps'",
    "line 9: unknown key 'colour'",
    'line 10: duration must be a positive integer',
    'line 11: priority must be an integer',
    "line 12: expected 'key = value'",
    "line 13: duplicate task 'build'",
    "line 15: invalid task name 'bad name'",
    "line 16: unknown section 'tasks'",
    'line 17: invalid section header',
    "line 19: invalid task name ''",
    // x keeps its first definition (1), so the value is "1x".
    'line 21: duration must be a positive integer',
  ]);
});

test('a Taskfile without tasks is invalid and that message comes last without a line', () => {
  assert.deepEqual(errorsOf(''), ['taskfile has no tasks']);
  assert.deepEqual(errorsOf('[vars]\nx = $\n'), ["line 2: stray '$'", 'taskfile has no tasks']);
  assert.deepEqual(errorsOf('[task bad name]\n'), ["line 1: invalid task name 'bad name'", 'taskfile has no tasks']);
});
