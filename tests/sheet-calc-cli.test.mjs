import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'tools', 'sheet-calc', 'cli.mjs');
const sheetCalc = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const lines = (text) => text.replace(/\r\n/g, '\n').replace(/\n$/, '');
const USAGE = 'usage: sheet-calc <command> [options]; commands: eval, get, deps, check, export, import';
const demo = '# demo\nA1: 4\nA2: =A1*2.5\nB1: "x"\nB2: =B1&A2\nC1: =A1>3\nA3: =1/0\n';

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sheet-calc-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (name, text) => {
    const file = join(directory, name);
    writeFileSync(file, text);
    return file;
  };
}

test('eval prints every defined cell in row-major order', (t) => {
  const result = sheetCalc('eval', workspace(t)('demo.sheet', demo));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lines(result.stdout), 'A1 = 4\nB1 = "x"\nC1 = TRUE\nA2 = 10\nB2 = "x10"\nA3 = #DIV/0!');
});

test('get prints one value and deps prints precedents, dependents and affected cells', (t) => {
  const file = workspace(t)('demo.sheet', demo);
  assert.equal(lines(sheetCalc('get', file, 'a2').stdout), '10');
  assert.equal(lines(sheetCalc('get', file, 'B2').stdout), '"x10"');
  const blank = sheetCalc('get', file, 'Z9');
  assert.equal(blank.status, 0);
  assert.equal(lines(blank.stdout), '');
  const invalid = sheetCalc('get', file, 'A0');
  assert.equal(invalid.status, 1);
  assert.equal(lines(invalid.stderr), "error: invalid cell 'A0'");
  assert.equal(lines(sheetCalc('deps', file, 'A2').stdout), 'precedents: A1\ndependents: B2\naffected: B2');
  // A1 feeds A2 and C1 directly, and B2 through A2.
  assert.equal(lines(sheetCalc('deps', file, 'a1').stdout),
    'precedents: (none)\ndependents: C1, A2\naffected: C1, A2, B2');
  const undefinedCell = sheetCalc('deps', file, 'Z9');
  assert.equal(undefinedCell.status, 1);
  assert.equal(lines(undefinedCell.stderr), 'error: cell Z9 is not defined');
});

test('check reports ok or every error cell with parse and cycle details', (t) => {
  const write = workspace(t);
  const good = sheetCalc('check', write('good.sheet', 'A1: 1\nA2: =A1+1\nB1: text\n'));
  assert.equal(good.status, 0);
  assert.equal(lines(good.stdout), 'ok cells=3 formulas=1');
  const sheet = 'A1: =B1+1\nB1: =A1\nC1: =1+*2\nA2: =A1&"!"\nB2: =IFERROR(A2, 0)\nC2: =SQRT(4)\nA3: =C1\nB3: 7\n';
  const bad = sheetCalc('check', write('bad.sheet', sheet));
  assert.equal(bad.status, 3);
  assert.equal(lines(bad.stdout), [
    'A1: #CYCLE! (cycle: A1, B1)',
    'B1: #CYCLE! (cycle: A1, B1)',
    "C1: #PARSE! (col 3: unexpected '*')",
    'A2: #CYCLE!',
    'C2: #NAME?',
    'A3: #PARSE!',
    'problems=6',
  ].join('\n'));
});

test('export writes CSV and import writes a canonical sheet', (t) => {
  const write = workspace(t);
  const file = write('demo.sheet', demo);
  const exported = sheetCalc('export', file, 'c2:a1');
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stdout, '4,x,TRUE\n10,x10,\n');
  const badRange = sheetCalc('export', file, 'A1:');
  assert.equal(badRange.status, 1);
  assert.equal(lines(badRange.stderr), "error: invalid range 'A1:'");
  const csv = write('data.csv', 'item,cost\r\nTea,"1,5"\r\nCake,3\r\n');
  const imported = sheetCalc('import', csv, '--at', 'b2');
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, 'B2: item\nC2: cost\nB3: Tea\nC3: 1,5\nB4: Cake\nC4: 3\n');
  assert.equal(sheetCalc('import', csv).stdout, 'A1: item\nB1: cost\nA2: Tea\nB2: 1,5\nA3: Cake\nB3: 3\n');
  const badAnchor = sheetCalc('import', csv, '--at', 'Q0');
  assert.equal(badAnchor.status, 1);
  assert.equal(lines(badAnchor.stderr), "error: invalid cell 'Q0'");
  const malformed = sheetCalc('import', write('bad.csv', 'a\n"b\nc"d\n'));
  assert.equal(malformed.status, 2);
  assert.equal(lines(malformed.stderr),
    'error: line 2: unterminated quoted field\nerror: line 3: unexpected quote in unquoted field');
});

test('invalid sheets exit 2 with every error', (t) => {
  const file = workspace(t)('bad.sheet', 'A1: 1\nA1: 2\nbad\nB1: "x\n');
  for (const args of [['eval', file], ['check', file], ['get', file, 'A1'], ['export', file, 'A1']]) {
    const result = sheetCalc(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(lines(result.stderr), [
      'error: line 2: duplicate cell A1 (first on line 1)',
      "error: line 3: missing ':'",
      'error: line 4: invalid string for B1',
    ].join('\n'));
  }
});

test('usage errors and unreadable files exit 1', (t) => {
  const file = workspace(t)('demo.sheet', demo);
  for (const args of [[], ['fly', file], ['eval'], ['eval', file, 'extra'], ['get', file], ['deps', file],
    ['export', file], ['import'], ['eval', file, '--at', 'A1'], ['import', file, '--at'], ['check', file, '--verbose']]) {
    const result = sheetCalc(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(lines(result.stderr), USAGE, args.join(' '));
  }
  const missing = join(tmpdir(), 'sheet-calc-missing-file.sheet');
  for (const args of [['eval', missing], ['import', missing]]) {
    const result = sheetCalc(...args);
    assert.equal(result.status, 1);
    assert.equal(lines(result.stderr), `error: cannot read ${missing}`);
  }
  // Arguments are validated before the file is read.
  assert.equal(lines(sheetCalc('get', missing, 'nope').stderr), "error: invalid cell 'nope'");
});

test('bundled example sheets evaluate; some pass check and one shows a cycle', () => {
  const directory = join(root, 'tools', 'sheet-calc', 'examples');
  const sheets = readdirSync(directory).filter((name) => name.endsWith('.sheet'));
  assert.ok(sheets.length >= 3, sheets.join(', '));
  const checks = sheets.map((name) => {
    const file = join(directory, name);
    const evaluated = sheetCalc('eval', file);
    assert.equal(evaluated.status, 0, `${name}: ${evaluated.stderr}`);
    assert.ok(evaluated.stdout.trim().split('\n').length >= 5, name);
    return sheetCalc('check', file);
  });
  assert.ok(checks.some((result) => result.status === 0));
  assert.ok(checks.some((result) => result.status === 3 && result.stdout.includes('#CYCLE! (cycle: ')));
});

test('the CLI is documented and exposed as an npm script', () => {
  const readme = join(root, 'tools', 'sheet-calc', 'README.md');
  assert.ok(existsSync(readme));
  const text = readFileSync(readme, 'utf8');
  for (const term of ['eval', 'get', 'deps', 'check', 'export', 'import', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?',
    '#PARSE!', '#CYCLE!', 'IFERROR', 'formatNumber', 'precedence']) {
    assert.ok(text.includes(term), term);
  }
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['sheet-calc'], 'node tools/sheet-calc/cli.mjs');
});
