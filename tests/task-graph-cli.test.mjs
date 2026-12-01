import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'tools', 'task-graph', 'cli.mjs');
// Asynchronous so independent invocations can run concurrently.
const run = (...args) => new Promise((resolve) => {
  execFile(process.execPath, [cli, ...args], { encoding: 'utf8' }, (error, stdout, stderr) => {
    resolve({ status: error ? error.code : 0, stdout, stderr });
  });
});
const all = (...calls) => Promise.all(calls.map((args) => run(...args)));
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const usage = 'usage: task-graph <command> <taskfile> [targets...] [options]; commands: validate, order, schedule, ' +
  'critical-path, stale, graph, explain, fmt, affected';

const diamond = [
  '[vars]', 'out = dist', '',
  '[task a]', 'cmd = make a', 'inputs = src/a/*.c', 'outputs = ${out}/a.o', 'duration = 3', '',
  '[task b]', 'deps = a', 'cmd = make b', 'duration = 2', 'tags = check', '',
  '[task c]', 'deps = a', 'cmd = make c', 'inputs = src/c.c', 'outputs = ${out}/c.o', 'duration = 4', '',
  '[task d]', 'deps = b, c', 'cmd = make d', 'duration = 1', 'tags = ship', '',
].join('\n');
const manifest = 'h1 src/a/x.c\nh2 dist/a.o\nh3 src/c.c\n';
// Digests follow the documented formula; dist/c.o is absent from the manifest.
const cache = JSON.stringify({ version: 1, tasks: {
  a: { inputs: sha('cmd make a\nh1 src/a/x.c\n'), outputs: sha('h2 dist/a.o\n') },
  b: { inputs: sha('cmd make b\n'), outputs: sha('') },
  c: { inputs: sha('cmd make c\nh3 src/c.c\n'), outputs: sha('') },
  d: { inputs: sha('cmd make d\n'), outputs: sha('') },
} });

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'task-graph-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const write = (name, text) => {
    const file = join(directory, name);
    writeFileSync(file, text);
    return file;
  };
  write.path = (name) => join(directory, name);
  return write;
}

function fixture(t) {
  const write = workspace(t);
  return { write, file: write('Taskfile', diamond), manifest: write('files.txt', manifest),
    cache: write('cache.json', cache) };
}

function expectOut(result, stdout, status = 0) {
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, `${stdout}\n`);
  assert.equal(result.status, status);
}

function expectErr(result, stderr, status) {
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `${stderr}\n`);
  assert.equal(result.status, status);
}

test('validate, order and critical-path print exact results for the whole graph or selected targets', async (t) => {
  const { file } = fixture(t);
  const [validated, order, partial, tagged, critical, criticalB] = await all(['validate', file], ['order', file],
    ['order', file, 'c'], ['order', file, '@check'], ['critical-path', file], ['critical-path', file, 'b']);
  // Stages [a], [b, c], [d]: three stages, the widest holding two tasks.
  expectOut(validated, 'ok tasks=4 edges=4 roots=1 leaves=1 stages=3 width=2');
  expectOut(order, 'a\nb\nc\nd');
  expectOut(partial, 'a\nc');
  expectOut(tagged, 'a\nb');
  // Finish times: a 3, b 5, c 7, d 8; the subgraph for b is a (3) then b (2).
  expectOut(critical, 'a -> c -> d\nlength 8');
  expectOut(criticalB, 'a -> b\nlength 5');
});

test('schedule prints the timeline by start and worker, then the makespan', async (t) => {
  const { file } = fixture(t);
  const [two, one, subgraph, gantt, failing, failingChart] = await all(['schedule', file, '--workers', '2'],
    ['schedule', file], ['schedule', file, 'b', '--workers', '3'], ['schedule', file, '--workers', '2', '--gantt'],
    ['schedule', file, '--workers', '2', '--fail', 'b'], ['schedule', file, '--workers', '2', '--fail', 'b', '--gantt']);
  // Ranks a 8, b 3, c 5, d 1. Two workers: a 0-3; c (w1) and b (w2) at 3; d at 7.
  expectOut(two, '0-3 w1 a\n3-7 w1 c\n3-5 w2 b\n7-8 w1 d\nmakespan 8');
  expectOut(one, '0-3 w1 a\n3-7 w1 c\n7-9 w1 b\n9-10 w1 d\nmakespan 10');
  expectOut(subgraph, '0-3 w1 a\n3-5 w1 b\nmakespan 5');
  expectOut(gantt, 'a w1 |###.....|\nc w1 |...####.|\nb w2 |...##...|\nd w1 |.......#|\nmakespan 8');
  // b fails at 5, cancelling d; c still runs to 7.
  expectOut(failing, '0-3 w1 a\n3-7 w1 c\n3-5 w2 b failed\ncancel d\nmakespan 7');
  expectOut(failingChart, 'a w1 |###....|\nc w1 |...####|\nb w2 |...xx..|\ncancel d\nmakespan 7');
});

test('stale classifies against the manifest and cache, exits 4 when anything is stale and drives schedule skips',
  async (t) => {
    const { file, manifest: files, cache: state } = fixture(t);
    const [whole, partial, scheduled, charted] = await all(['stale', file, '--manifest', files, '--cache', state],
      ['stale', file, 'b', '--manifest', files, '--cache', state],
      ['schedule', file, '--workers', '2', '--manifest', files, '--cache', state],
      ['schedule', file, '--gantt', '--manifest', files, '--cache', state]);
    // a and b match their cache; c's output dist/c.o is missing; d's own digests match but c is stale.
    expectOut(whole,
      'a: up-to-date\nb: up-to-date\nc: stale outputs-missing\nd: stale dependency-stale via c\n2 stale, 2 up-to-date', 4);
    expectOut(partial, 'a: up-to-date\nb: up-to-date\n0 stale, 2 up-to-date');
    // a and b are skipped at time 0, so c starts immediately and d follows.
    expectOut(scheduled, 'skip a\nskip b\n0-4 w1 c\n4-5 w1 d\nmakespan 5');
    expectOut(charted, 'skip a\nskip b\nc w1 |####.|\nd w1 |....#|\nmakespan 5');
  });

test('explain prints every detail and, with a manifest and cache, matches and status', async (t) => {
  const { file, manifest: files, cache: state } = fixture(t);
  const [d, a, c, dState] = await all(['explain', file, 'd'], ['explain', file, 'a', '--manifest', files, '--cache', state],
    ['explain', file, 'c', '--manifest', files, '--cache', state],
    ['explain', file, 'd', '--manifest', files, '--cache', state]);
  expectOut(d, ['task: d', 'cmd: make d', 'duration: 1', 'priority: 0', 'tags: ship', 'deps: b, c',
    'dependents: (none)', 'upstream: a, b, c', 'inputs: (none)', 'outputs: (none)', 'position: 4 of 4'].join('\n'));
  expectOut(a, ['task: a', 'cmd: make a', 'duration: 3', 'priority: 0', 'tags: (none)', 'deps: (none)',
    'dependents: b, c', 'upstream: (none)', 'inputs: src/a/*.c', 'outputs: dist/a.o', 'position: 1 of 4',
    'matched inputs: src/a/x.c', 'matched outputs: dist/a.o', 'status: up-to-date', 'causes: (none)'].join('\n'));
  assert.deepEqual(c.stdout.trim().split('\n').slice(-4), ['matched inputs: src/c.c', 'matched outputs: (none)',
    'status: stale outputs-missing', 'causes: c (outputs-missing)']);
  assert.deepEqual(dState.stdout.trim().split('\n').slice(-2),
    ['status: stale dependency-stale via c', 'causes: c (outputs-missing)']);
});

test('graph exports DOT by default and JSON plans of the selected subgraph', async (t) => {
  const { file } = fixture(t);
  const [byDefault, dot, json] = await all(['graph', file], ['graph', file, '--format', 'dot'],
    ['graph', file, 'c', '--format', 'json']);
  const expectedDot = ['digraph tasks {', '  rankdir=LR;', '  node [shape=box];', '  "a" [label="a (3)"];',
    '  "b" [label="b (2)"];', '  "c" [label="c (4)"];', '  "d" [label="d (1)"];', '  "a" -> "b";', '  "a" -> "c";',
    '  "b" -> "d";', '  "c" -> "d";', '}'].join('\n');
  expectOut(byDefault, expectedDot);
  expectOut(dot, expectedDot);
  const plan = { version: 1, order: ['a', 'c'], stages: [['a'], ['c']], tasks: [
    { name: 'a', deps: [], dependents: ['c'], duration: 3, priority: 0, tags: [], cmd: 'make a',
      inputs: ['src/a/*.c'], outputs: ['dist/a.o'] },
    { name: 'c', deps: ['a'], dependents: [], duration: 4, priority: 0, tags: [], cmd: 'make c',
      inputs: ['src/c.c'], outputs: ['dist/c.o'] },
  ] };
  expectOut(json, JSON.stringify(plan, null, 2));
});

test('--var overrides file variables, last one wins, and must be NAME=VALUE', async (t) => {
  const { file, write } = fixture(t);
  const needsVar = write('needs.txt', '[task a]\nduration = ${d}\n');
  const [build, twice, missing, provided, digit, bare] = await all(['explain', file, 'a', '--var', 'out=build'],
    ['explain', file, 'a', '--var', 'out=one', '--var', 'out=two=2'], ['critical-path', needsVar],
    ['critical-path', needsVar, '--var', 'd=2'], ['order', file, '--var', '1x=2'], ['order', file, '--var', 'novalue']);
  const outputs = (result) => result.stdout.split('\n').find((line) => line.startsWith('outputs: '));
  assert.equal(outputs(build), 'outputs: build/a.o');
  assert.equal(outputs(twice), 'outputs: two=2/a.o');
  expectErr(missing, "error: line 2: undefined variable 'd'", 2);
  expectOut(provided, 'a\nlength 2');
  expectErr(digit, "error: invalid --var '1x=2'", 1);
  expectErr(bare, "error: invalid --var 'novalue'", 1);
});

test('invalid Taskfiles exit 2 with every error and cycles exit 3', async (t) => {
  const write = workspace(t);
  const broken = write('broken.txt', '[task a]\ndeps = b, a, b\nduration = soon\n[task b]\ncmd = ${nope}\n');
  const graph = write('graph.txt', '[task a]\ndeps = b, a, b, zz\n[task b]\n');
  const cyclic = write('cyclic.txt', '[task a]\ndeps = c\n[task b]\ndeps = a\n[task c]\ndeps = b\n');
  const commands = ['validate', 'order', 'schedule', 'critical-path', 'graph'];
  const [parsed, targeted, validated, ...cycles] = await all(['validate', broken], ['order', broken, 'zz'],
    ['order', graph], ...commands.map((command) => [command, cyclic]));
  expectErr(parsed, "error: line 3: duration must be a positive integer\nerror: line 5: undefined variable 'nope'", 2);
  // Parsing fails before targets are resolved.
  assert.equal(targeted.status, 2);
  expectErr(validated, ["error: task 'a' depends on itself", "error: task 'a' lists dependency 'b' more than once",
    "error: task 'a' depends on unknown task 'zz'"].join('\n'), 2);
  // Sorted walk: a -> c -> b -> a.
  for (const result of cycles) expectErr(result, 'error: dependency cycle a -> c -> b -> a', 3);
});

test('fmt prints the canonical Taskfile with resolved values and is idempotent', async (t) => {
  const { file, write } = fixture(t);
  const canonical = ['[vars]', 'out = dist', '', '[task a]', 'inputs = src/a/*.c', 'outputs = dist/a.o', 'cmd = make a',
    'duration = 3', '', '[task b]', 'deps = a', 'cmd = make b', 'duration = 2', 'tags = check', '', '[task c]',
    'deps = a', 'inputs = src/c.c', 'outputs = dist/c.o', 'cmd = make c', 'duration = 4', '', '[task d]',
    'deps = b, c', 'cmd = make d', 'tags = ship'].join('\n');
  const [formatted, overridden] = await all(['fmt', file], ['fmt', file, '--var', 'out=o$', '--var', 'note=1']);
  expectOut(formatted, canonical);
  // Overrides are resolved into the output and "$" is written as "$$".
  assert.equal(overridden.stdout.split('\n\n')[0], '[vars]\nnote = 1\nout = o$$');
  assert.ok(overridden.stdout.includes('\noutputs = o$$/a.o\n'));
  expectOut(await run('fmt', write('again.txt', formatted.stdout)), canonical);
});

test('affected lists changed-file and downstream tasks of the selected subgraph', async (t) => {
  const { file } = fixture(t);
  const [single, both, outside, none] = await all(['affected', file, '--changed', 'src/c.c'],
    ['affected', file, '--changed', 'src\\a\\x.c, src/c.c'], ['affected', file, 'b', '--changed', 'src/c.c'],
    ['affected', file, '--changed', '']);
  expectOut(single, 'c: files src/c.c\nd: via c\n2 of 4 tasks affected');
  expectOut(both, 'a: files src/a/x.c\nb: via a\nc: files src/c.c; via a\nd: via b, c\n4 of 4 tasks affected');
  expectOut(outside, '0 of 2 tasks affected');
  expectOut(none, '0 of 4 tasks affected');
});

test('usage, option, read, target, manifest and cache errors exit 1', async (t) => {
  const { file, manifest: files, cache: state, write } = fixture(t);
  const missing = write.path('missing.txt');
  const usageCases = [[], ['fly', file], ['validate'], ['validate', file, 'a'], ['explain', file], ['stale', file],
    ['stale', file, '--manifest', files], ['schedule', file, '--bogus'], ['schedule', file, '--workers'],
    ['graph', file, '--format'], ['order', file, '--var'], ['fmt', file, 'a'], ['order', file, '--gantt'], ['order', file, '--fail', 'a'], ['affected', file], ['explain', file, 'a', '--format', 'json'],
    ['order', missing, '--workers', '2']];
  const cases = [
    [['schedule', missing, '--workers', '0'], 'error: --workers must be a positive integer'],
    [['schedule', file, '--workers', '2.5'], 'error: --workers must be a positive integer'],
    [['graph', file, '--format', 'svg'], 'error: --format must be dot or json'],
    [['schedule', file, '--manifest', files], 'error: --manifest and --cache must be used together'],
    [['explain', file, 'a', '--cache', state], 'error: --manifest and --cache must be used together'],
    [['order', missing], `error: cannot read ${missing}`],
    [['order', file, 'zz'], "error: unknown task 'zz'"],
    [['order', file, '@nope'], "error: no task has tag 'nope'"],
    [['schedule', file, '--fail', 'a,zz'], "error: unknown task 'zz'"],
    [['explain', file, 'zz', '--manifest', missing, '--cache', missing], "error: unknown task 'zz'"],
    [['stale', file, '--manifest', missing, '--cache', state], `error: cannot read ${missing}`],
    [['stale', file, '--manifest', files, '--cache', missing], `error: cannot read ${missing}`],
    [['stale', file, '--manifest', write('bad.txt', 'justahash\n'), '--cache', state],
      "error: manifest line 1: expected '<hash> <path>'"],
    [['stale', file, '--manifest', files, '--cache', write('old.json', '{"version":2,"tasks":{}}')],
      'error: invalid cache: expected version 1'],
  ];
  const results = await all(...usageCases, ...cases.map(([args]) => args));
  usageCases.forEach((args, position) => expectErr(results[position], usage, 1));
  cases.forEach(([, message], position) => expectErr(results[usageCases.length + position], message, 1));
});

test('bundled examples validate and come with a manifest and cache that show propagation', async () => {
  const directory = join(root, 'tools', 'task-graph', 'examples');
  const taskfiles = readdirSync(directory).filter((name) => name.endsWith('.taskfile'));
  assert.ok(taskfiles.length >= 3);
  const statuses = await Promise.all(taskfiles.map(async (name) => {
    const file = join(directory, name);
    const base = join(directory, name.replace(/\.taskfile$/, ''));
    const state = ['--manifest', `${base}.manifest`, '--cache', `${base}.cache.json`];
    const [validated, stale, scheduled, graph] = await all(['validate', file], ['stale', file, ...state],
      ['schedule', file, '--workers', '2', ...state], ['graph', file, '--format', 'json']);
    assert.equal(validated.status, 0, `${name}: ${validated.stderr}`);
    const count = Number(validated.stdout.match(/tasks=(\d+)/)[1]);
    assert.ok([0, 4].includes(stale.status), `${name}: ${stale.stderr}`);
    const lines = stale.stdout.trim().split('\n');
    assert.equal(lines.length, count + 1, name);
    assert.equal(scheduled.status, 0, `${name}: ${scheduled.stderr}`);
    assert.match(scheduled.stdout, /\nmakespan \d+\n$/);
    assert.equal(JSON.parse(graph.stdout).order.length, count, name);
    return lines.slice(0, -1);
  }));
  assert.ok(statuses.flat().some((line) => line.includes(': stale dependency-stale via ')));
  assert.ok(statuses.flat().some((line) => line.endsWith(': up-to-date')));
});

test('the CLI is documented and exposed as an npm script', () => {
  const readme = join(root, 'tools', 'task-graph', 'README.md');
  assert.ok(existsSync(readme));
  const text = readFileSync(readme, 'utf8');
  for (const term of ['validate', 'order', 'schedule', 'critical-path', 'stale', 'graph', 'explain', 'fmt', 'affected',
    '--var', '--gantt', '--fail', '--changed', 'missing-cache', 'inputs-changed', 'outputs-missing', 'outputs-changed',
    'dependency-stale', 'digraph', '**']) {
    assert.ok(text.includes(term), term);
  }
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['task-graph'], 'node tools/task-graph/cli.mjs');
});
