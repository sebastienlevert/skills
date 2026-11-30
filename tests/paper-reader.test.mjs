import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { atlas, base, fixture, receiptFor, runPaper, types } from './helpers/paper-fixture.mjs';
import { validateMarketplace } from '../scripts/validate-marketplace.mjs';

test('one discoverable paper skill replaces the legacy invocation and has linked local contracts', () => {
  const result = validateMarketplace();
  assert(result.skills.includes('paper'));
  assert(!result.skills.includes('paper-strategist'));
  const source = readFileSync(join(base, 'SKILL.md'), 'utf8');
  for (const [, target] of source.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    assert(readFileSync(join(base, target), 'utf8').trim(), target);
  }
});

test('type starters regenerate from one atlas and preserve each outcome without private topic rules', () => {
  assert.equal(runPaper('themes', '--check').status, 0);
  assert.equal(runPaper('templates', '--check').status, 0);
  for (const selected of types) {
    const source = readFileSync(join(base, 'templates', `${selected.id}.html`), 'utf8');
    assert.equal((source.match(/<section id="paper-section-/g) || []).length, 5);
    assert.match(source, /id="terminology"/);
    assert.doesNotMatch(source, /id="(?:paper-reader-persona|paper-palette|paper-use-default)"|<footer\b|<details\b/);
    assert.match(source, /class="heading-anchor" href="#[^"]+-heading"/);
    assert.doesNotMatch(source, /id="component-library"/);
    const coverage = selected.mainSections.flatMap((group) => group.required);
    assert.deepEqual([...coverage].sort(), selected.required.map((topic) => topic.id).sort());
  }
  const rules = JSON.parse(readFileSync(join(base, 'references', 'critical-content-rules.json'), 'utf8'));
  assert(!rules.evaluationServiceTopic);
});

test('template regeneration remains portable when Git checks out CRLF without attributes', (t) => {
  const value = fixture(t);
  const portable = join(value.directory, 'portable-skill');
  cpSync(base, portable, { recursive: true });
  for (const path of [
    join(portable, 'assets', 'paper.html'),
    join(portable, 'assets', 'product-story.html'),
    join(portable, 'assets', 'reading.css'),
    join(portable, 'assets', 'product-story.css'),
    ...types.map((selected) => join(portable, 'templates', `${selected.id}.html`)),
  ]) {
    writeFileSync(path, readFileSync(path, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
  for (const command of ['themes', 'templates']) {
    const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
      [join(portable, 'scripts', 'paper.py'), command, '--check'],
      { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(result.status, 0, `${command}: ${result.stdout}${result.stderr}`);
  }
});

test('both atlases retain valid executable scripts, generic SVG examples and the complete component catalog', () => {
  for (const file of [atlas, join(base, 'assets', 'product-story.html')]) {
    const source = readFileSync(file, 'utf8');
    for (const [, attrs, script] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (!attrs.includes('application/json')) new Script(script);
    }
    const contract = JSON.parse(source.match(/<script[^>]+id="paper-template-contract"[^>]*>([\s\S]*?)<\/script>/)[1]);
    assert.equal(contract.criticalRules.readerPersona, false);
    assert.equal(contract.criticalRules.nativeSubsections, true);
    for (const component of contract.components) {
      assert(source.includes(`data-template-component="${component}"`), component);
    }
    assert.doesNotMatch(source, /Pensieve|slevert|sharepoint|INC-104|M365-Copilot-Agent-Evals|@microsoft\/vally/i);
    assert.doesNotMatch(source, /<(?:img|image|foreignObject|iframe|footer)\b/i);
    assert.match(source, /<svg\b[^>]*viewBox=/i);
  }
});

test('creation is a draft and unfinished placeholders cannot pass review', (t) => {
  const { directory } = fixture(t);
  const draft = join(directory, 'draft.html');
  const created = runPaper('init', draft, '--type', 'delivery-roadmap', '--palette', 'forest');
  assert.equal(created.data.status, 'draft');
  const checked = runPaper('review', draft);
  assert.equal(checked.data.status, 'hold');
  assert(checked.data.issues.some((issue) => issue.includes('drafting guidance')));
  assert.equal(runPaper('init', draft, '--type', 'delivery-roadmap').status, 1);
});

test('escaped scalar text and inert code remain safe; active HTML slot injection is rejected', (t) => {
  const value = fixture(t, 'product-vision', { fields: { TITLE: '<img src=x onerror=alert(1)>' } });
  assert.match(readFileSync(value.paper, 'utf8'), /&lt;img src=x onerror=alert\(1\)&gt;/);
  const fields = join(value.directory, 'unsafe.json');
  for (const unsafe of ['<script>fetch("https://example.com")</script>', '<p onclick="alert(1)">Text</p>',
    '<img src="https://example.com/image.png">', '<a href="file:///C:/private.md">Local</a>',
    '<svg><use href="https://example.com/diagram.svg#node"></use></svg>',
    '<svg><path fill="url(https://example.com/paint.svg)"></path></svg>']) {
    writeFileSync(fields, JSON.stringify({ SECTION_1_HTML: unsafe }));
    assert.equal(runPaper('init', join(value.directory, 'unsafe.html'), '--type', 'product-vision', '--content', fields).status, 1);
  }
});

test('all seven types require substantive review, not just a successful HTML check', (t) => {
  for (const selected of types) {
    const value = fixture(t, selected.id);
    const source = readFileSync(value.paper, 'utf8');
    assert.match(source, /<header\b[^>]*class="paper-head"[^>]*>[\s\S]*?<h1\b[^>]*>Synthetic paper fixture<\/h1>/);
    assert.doesNotMatch(source, /<footer\b/);
    assert.match(source, /<h3[^>]*>Additional context[\s\S]*?synthetic verification fixture/);
    const incomplete = runPaper('review', value.paper);
    assert.equal(incomplete.data.status, 'needs-author-review', JSON.stringify(incomplete.data));
    assert.equal(incomplete.status, 1);
    const receipt = receiptFor(value.paper, selected);
    writeFileSync(value.receipt, JSON.stringify(receipt));
    assert.equal(runPaper('review', value.paper, '--author-review', value.receipt).data.status, 'ready');
    receipt.checks['type-outcome-1'].status = 'fail';
    writeFileSync(value.receipt, JSON.stringify(receipt));
    assert.equal(runPaper('review', value.paper, '--author-review', value.receipt).data.status, 'hold');
  }
});

test('exact byte hash invalidates a review after content or line-ending changes', (t) => {
  const value = fixture(t);
  const receipt = receiptFor(value.paper, value.selected);
  writeFileSync(value.receipt, JSON.stringify(receipt));
  writeFileSync(value.paper, readFileSync(value.paper, 'utf8').replace(/\n/g, '\r\n'));
  const checked = runPaper('review', value.paper, '--author-review', value.receipt);
  assert(checked.data.issues.some((issue) => issue.includes('stale')));
});

test('conditional coverage and actual browser evidence cannot be silently assumed', (t) => {
  const value = fixture(t, 'architecture-and-convergence');
  const receipt = receiptFor(value.paper, value.selected);
  const conditional = value.selected.conditional[0];
  receipt.conditionalCoverage[conditional.id] = { applies: true, reason: 'The requested fixture now needs this scope.' };
  receipt.browser.mobile = null;
  writeFileSync(value.receipt, JSON.stringify(receipt));
  const checked = runPaper('review', value.paper, '--author-review', value.receipt);
  assert(checked.data.issues.some((issue) => issue.includes(conditional.id)));
  assert(checked.data.issues.some((issue) => issue.includes('mobile')));
});

test('structural holds catch local source links, duplicate/broken IDs, missing terms and extra h2 groups', (t) => {
  for (const [fragment, expected] of [
    ['<a href="../private.md">Local evidence</a>', 'HTTPS'],
    ['<p id="sources">Duplicate</p>', 'duplicate'],
    ['<p id>Malformed identifier</p>', 'Empty'],
    ['<a href="#missing-source">Broken anchor</a>', 'Broken'],
    ['<h2>Sixth major heading</h2>', 'h3/h4'],
    ['<details data-reader-depth="2"><p data-paper-critical="true">Essential caveat</p></details>', 'qualifications'],
  ]) {
    const value = fixture(t);
    writeFileSync(value.paper, readFileSync(value.paper, 'utf8').replace('</main>', fragment + '</main>'));
    const checked = runPaper('review', value.paper, '--structure-only');
    assert(checked.data.issues.some((issue) => issue.includes(expected)), JSON.stringify(checked.data));
  }
  const value = fixture(t);
  writeFileSync(value.paper, readFileSync(value.paper, 'utf8').replace(/<dt>Fixture<\/dt><dd>[^<]*<\/dd>/, ''));
  assert(runPaper('review', value.paper).data.issues.some((issue) => issue.includes('terms')));
});

test('core budget includes the argument while leaving genuine visible technical reference available', (t) => {
  const value = fixture(t);
  let source = readFileSync(value.paper, 'utf8');
  const reference = 'reference '.repeat(1600);
  source = source.replace('Synthetic reference only.', reference);
  writeFileSync(value.paper, source);
  assert.equal(runPaper('review', value.paper, '--structure-only').status, 0);
  writeFileSync(value.paper, source.replace('</main>', `<p>${reference}</p></main>`));
  assert(runPaper('review', value.paper).data.issues.some((issue) => issue.includes('Core narrative')));
});

test('both layouts support every outcome and preserve legacy titles, deep IDs, tables and footer context', (t) => {
  for (const selected of types) {
    const value = fixture(t, selected.id, { template: 'product-story' });
    const checked = runPaper('review', value.paper, '--structure-only');
    assert.equal(checked.status, 0, JSON.stringify(checked.data));
    assert.match(readFileSync(value.paper, 'utf8'), /data-template-variant="product-story"/);
  }
  const value = fixture(t, 'product-vision', { fields: {
    HERO_TITLE_HTML: 'A <span class="gradient-text">bounded direction</span>',
    SECTION_3_HTML: '<p>Scope remains visible.</p><details id="legacy-detail"><summary id="old-summary">Proof <span id="summary-fragment">&amp; limits</span></summary>' +
      '<h3 id="old-heading"><span id="heading-fragment">Proof &amp; limits</span></h3><table id="exact-table"><tbody><tr><td>12 &amp; 14</td></tr></tbody></table>' +
      '<p><a href="#old-heading">Historical deep link</a></p></details>',
  } });
  const source = readFileSync(value.paper, 'utf8');
  assert.match(source, /<h1[^>]*>A <span class="gradient-text">bounded direction<\/span><\/h1>/);
  assert.match(source, /<section[^>]*id="legacy-detail"/);
  assert.match(source, /<h3 id="old-summary">Proof &amp; limits<a/);
  assert.match(source, /<span id="old-heading" class="paper-legacy-anchor"/);
  assert.match(source, /<span id="summary-fragment" class="paper-legacy-anchor"/);
  assert.match(source, /<span id="heading-fragment" class="paper-legacy-anchor"/);
  assert(source.includes(value.fields.SECTION_3_HTML.match(/<table[\s\S]*?<\/table>/)[0]));
  assert.doesNotMatch(source, /<details\b|<summary\b|<footer\b/);
  const inline = join(value.directory, 'inline.json');
  writeFileSync(inline, JSON.stringify({ HERO_TITLE_HTML: '<section>Invalid title structure</section>' }));
  assert.equal(runPaper('init', join(value.directory, 'invalid.html'), '--type', 'product-vision', '--content', inline).status, 1);
});

test('normalizing legacy IDs cannot turn escaped attribute data into executable markup', (t) => {
  const value = fixture(t, 'product-vision', { fields: {
    SECTION_3_HTML: '<p>Explicitly synthetic context.</p><details><summary id="safe&quot; onmouseover=&quot;alert(1)">A safe title</summary>' +
      '<h3 id="old&quot; onfocus=&quot;alert(2)">A safe title</h3><p>Actual content survives.</p></details>',
  } });
  const source = readFileSync(value.paper, 'utf8');
  assert.match(source, /href="#safe&amp;quot;|href="#safe&quot;/);
  assert.doesNotMatch(source, /(?:id|href)="[^"]*"\s+on(?:mouseover|focus)="/);
});

test('malformed receipt structures return a hold instead of an exception', (t) => {
  const value = fixture(t);
  for (const receipt of [[], { checks: [], conditionalCoverage: [], browser: [] }]) {
    writeFileSync(value.receipt, JSON.stringify(receipt));
    assert.equal(runPaper('review', value.paper, '--author-review', value.receipt).data.status, 'hold');
  }
});

test('headings and empty coverage aliases cannot stand in for actual overview or required content', (t) => {
  const value = fixture(t);
  const source = readFileSync(value.paper, 'utf8');
  writeFileSync(value.paper, source.replace(/<div id="findings">[\s\S]*?<\/div>/, '<div id="findings"><h3>Findings</h3></div>'));
  assert(runPaper('review', value.paper).data.issues.some((issue) => issue.includes('findings')));
  writeFileSync(value.paper, source.replace(/<section id="paper-section-2">[\s\S]*?<\/section>/,
    '<section id="paper-section-2"><h2>Summary</h2><details data-reader-depth="2"><p id="summary">Hidden argument</p></details></section>'));
  assert(runPaper('review', value.paper).data.issues.some((issue) => issue.includes('useful overview')));
});

test('checklists start unapproved and can be regenerated only for the explicitly named file', (t) => {
  const value = fixture(t);
  assert.equal(runPaper('review', value.paper, '--checklist', value.receipt).data.status, 'needs-author-review');
  const checklist = JSON.parse(readFileSync(value.receipt, 'utf8'));
  assert(Object.values(checklist.checks).every((answer) => answer.status === 'needs-review'));
  assert.equal(checklist.browser.mobile, null);
  assert.equal(runPaper('review', value.paper, '--checklist', value.receipt).status, 1);
  assert.equal(runPaper('review', value.paper, '--checklist', value.receipt, '--overwrite-checklist').data.status, 'needs-author-review');
  assert.equal(runPaper('review', value.paper, '--checklist', value.paper, '--overwrite-checklist').status, 1);
  assert.match(readFileSync(value.paper, 'utf8'), /<!doctype html>/i);
});
