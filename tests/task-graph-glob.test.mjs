import assert from 'node:assert/strict';
import test from 'node:test';
import { createMatcher, expandBraces, expandGlobs, matchGlob, normalizePath } from '../tools/task-graph/glob.mjs';

function check(cases) {
  for (const [pattern, path, expected] of cases) {
    assert.equal(matchGlob(pattern, path), expected, `${pattern} vs ${path}`);
  }
}

test('normalizePath uses forward slashes and resolves ., .. and repeated separators', () => {
  assert.equal(normalizePath('.\\src\\\\a\\.\\b.js'), 'src/a/b.js');
  assert.equal(normalizePath('./a/../b'), 'b');
  assert.equal(normalizePath('../x/./y/'), '../x/y');
  assert.equal(normalizePath('a/b/../../..'), '..');
  assert.equal(normalizePath('../../a'), '../../a');
  assert.equal(normalizePath('/abs//p/'), 'abs/p');
  assert.equal(normalizePath(''), '');
});

test('* and ? never cross a slash; * may be empty and dot files are not special', () => {
  check([
    ['src/*.js', 'src/a.js', true], ['src/*.js', 'src/.js', true], ['src/*.js', 'src/sub/a.js', false],
    ['*', 'README', true], ['*', 'a/b', false], ['.*', '.env', true], ['*.test.*', 'a.test.js', true],
    ['src/?.js', 'src/a.js', true], ['src/?.js', 'src/ab.js', false], ['src/?.js', 'src/.js', false],
    ['a?b', 'a/b', false], ['*.JS', 'a.js', false],
    // ? is one Unicode code point, including astral characters.
    ['?.txt', '\u00e9.txt', true], ['?.txt', '\u{1F600}.txt', true], ['??.txt', '\u{1F600}.txt', false],
  ]);
});

test('a ** segment matches zero or more whole segments; elsewhere ** acts like *', () => {
  check([
    ['src/**/*.js', 'src/a.js', true], ['src/**/*.js', 'src/x/y/a.js', true], ['src/**/*.js', 'lib/a.js', false],
    ['**/*.md', 'README.md', true], ['**/*.md', 'docs/a/b.md', true],
    ['dist/**', 'dist', true], ['dist/**', 'dist/a/b', true], ['dist/**', 'distx/a', false],
    ['a/**/b', 'a/b', true], ['a/**/b', 'a/x/y/b', true], ['a/**/b', 'a/xb', false],
    ['a**b', 'axyb', true], ['a**b', 'a/b', false], ['**', 'anything/deep/x', true],
  ]);
});

test('braces expand in order, nest, allow empty alternatives and must balance', () => {
  assert.deepEqual(expandBraces('src/{a,b}/*.{js,ts}'), ['src/a/*.js', 'src/a/*.ts', 'src/b/*.js', 'src/b/*.ts']);
  assert.deepEqual(expandBraces('{a,{b,c}d}'), ['a', 'bd', 'cd']);
  assert.deepEqual(expandBraces('x{,.min}.js'), ['x.js', 'x.min.js']);
  assert.deepEqual(expandBraces('{a}'), ['a']);
  assert.deepEqual(expandBraces('{}'), ['']);
  assert.deepEqual(expandBraces('plain'), ['plain']);
  assert.throws(() => expandBraces('src/{a'), { message: "invalid pattern 'src/{a': unbalanced braces" });
  assert.throws(() => expandBraces('a}b{'), { message: "invalid pattern 'a}b{': unbalanced braces" });
  assert.throws(() => matchGlob('src/{a', 'src/a'), { message: "invalid pattern 'src/{a': unbalanced braces" });
  // Each expansion is normalized, so "./x.js" is just "x.js".
  check([['{.,lib}/x.js', 'x.js', true], ['{.,lib}/x.js', 'lib/x.js', true], ['*.{js,ts}', 'a.ts', true],
    ['*.{js,ts}', 'a.tsx', false]]);
});

test('patterns and paths are both normalized and other characters are literal', () => {
  check([
    ['./src\\*.js', 'src/./a.js', true], ['src/../lib/*.js', 'lib\\a.js', true],
    ['a+(b).js', 'a+(b).js', true], ['a.js', 'abjs', false], ['[ab].js', 'a.js', false], ['[ab].js', '[ab].js', true],
    ['^$|x', '^$|x', true],
  ]);
  const matcher = createMatcher('src/**/*.ts');
  assert.equal(matcher('src/x/y.ts'), true);
  assert.equal(matcher('lib/y.ts'), false);
});

test('expandGlobs returns sorted unique normalized matches and negations exclude from any position', () => {
  const paths = ['src/b.js', 'src\\a.js', './src/a.js', 'src/a.test.js', 'lib/c.js', 'src/Z.js', 'docs/x.md'];
  // Ordinal order puts "src/Z.js" before "src/a.js".
  assert.deepEqual(expandGlobs(['!**/*.test.js', 'src/*.js', 'lib/*.js'], paths),
    ['lib/c.js', 'src/Z.js', 'src/a.js', 'src/b.js']);
  assert.deepEqual(expandGlobs(['src/*.js', '!src/a*'], paths), ['src/Z.js', 'src/b.js']);
  assert.deepEqual(expandGlobs(['!docs/**'], paths), []);
  assert.deepEqual(expandGlobs([], paths), []);
});
