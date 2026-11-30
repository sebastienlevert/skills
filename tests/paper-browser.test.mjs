import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { atlas, base, fixture } from './helpers/paper-fixture.mjs';

const options = { skip: !process.env.PAPER_BROWSER, timeout: 120_000 };
const layouts = ['enriched', 'product-story'];

async function browserFor(t) {
  const channel = process.env.PAPER_BROWSER;
  const browser = await chromium.launch({ headless: true, ...(channel === 'chromium' ? {} : { channel }) });
  t.after(() => browser.close());
  return browser;
}

async function contextFor(browser, settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...settings });
  await context.addInitScript(() => {
    window.__paperErrors = [];
    window.addEventListener('error', (event) => window.__paperErrors.push(event.message || 'Unknown window error'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async (value) => { window.__paperCopied = value; } },
    });
  });
  return context;
}

async function open(context, file) {
  const page = await context.newPage(), errors = [], requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route(/^https?:/, (route) => { requests.push(route.request().url()); return route.abort(); });
  await page.goto(pathToFileURL(file).href);
  await page.waitForTimeout(100);
  return { page, errors, requests };
}

async function reveal(page, selector) {
  await page.locator(selector).evaluate((node) => {
    for (let parent = node; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
  });
}

async function clean(result, frame = result.page) {
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.requests, []);
  assert.deepEqual(await frame.evaluate(() => window.__paperErrors), []);
}

test('both finished layouts keep visible anchors, exact code copy and author-selected palettes offline', options, async (t) => {
  const browser = await browserFor(t);
  for (const template of layouts) {
    const value = fixture(t, 'research-and-investigation', { palette: 'forest', template });
    const context = await contextFor(browser);
    const result = await open(context, value.paper), { page } = result;
    assert.equal(await page.locator('#paper > section').count(), 5);
    assert.equal(await page.locator('.sidebar .contents-list a').count(), 5);
    assert.equal(await page.locator('meta[name="paper-default-palette"]').getAttribute('content'), 'forest');
    assert.equal(await page.locator('html').getAttribute('data-palette'), 'forest');
    assert.equal(await page.locator('#paper-palette,#paper-reader-persona,#paper-use-default,details,footer,.reader-section-controls').count(), 0);
    assert.equal(await page.locator('#depth-one').evaluate((node) => node.tagName), 'SECTION');
    assert(await page.locator('#deep-target').isVisible());
    await page.locator('a[href="#deep-target"]').click();
    assert.equal(new URL(page.url()).hash, '#deep-target');
    assert(await page.locator('#fixture-code [class^="syn-"]').count() > 0);
    await page.locator('#fixture-code').locator('..').getByRole('button', { name: /copy code/i }).click();
    assert.equal(await page.evaluate(() => window.__paperCopied), '{\n  "sample": true\n}');
    const previous = await page.locator('html').getAttribute('data-theme');
    await page.locator('#theme-button').click();
    assert.notEqual(await page.locator('html').getAttribute('data-theme'), previous);
    await clean(result);
    await context.close();
  }
});

test('author-only previews export defaults and browser-saved copies reopen twice without duplicate controls', options, async (t) => {
  const browser = await browserFor(t);
  for (const template of layouts) {
    const value = fixture(t, 'product-vision', { template });
    const context = await contextFor(browser, { acceptDownloads: true });
    const source = template === 'enriched' ? atlas : join(base, 'assets', 'product-story.html');
    const result = await open(context, source), { page } = result;
    assert.equal(await page.locator('.topbar select').count(), 0);
    await reveal(page, '#paper-default-palette');
    await page.locator('#paper-default-palette').selectOption('indigo');
    await page.locator('#paper-set-default').click();
    await reveal(page, '#paper-palette');
    await page.locator('#paper-palette').selectOption('rose');
    await page.locator('#paper-use-default').click();
    assert.equal(await page.locator('#paper-palette').inputValue(), 'indigo');
    await reveal(page, '#paper-download-default');
    const pending = page.waitForEvent('download');
    await page.locator('#paper-download-default').click();
    const exported = join(value.directory, 'configured.html');
    await (await pending).saveAs(exported);
    await clean(result);
    let file = exported, previous;
    for (let pass = 0; pass < 3; pass++) {
      const current = await open(context, file);
      assert.equal(await current.page.locator('html').getAttribute('data-palette'), 'indigo');
      assert.equal(await current.page.locator('#paper > section').count(), 5);
      const counts = await current.page.evaluate(() => ({
        headings: document.querySelectorAll('.heading-anchor').length,
        tools: document.querySelectorAll('.figure-tools').length,
        code: document.querySelectorAll('.code-panel').length,
        steps: document.querySelectorAll('#fv-steps button').length,
        scenarios: document.querySelectorAll('#fv-scenario option').length,
        gantt: document.querySelectorAll('.rm-mobile-controls').length,
        nestedCode: document.querySelectorAll('.code-panel .code-panel').length,
        repeatedLinks: Array.from(document.querySelectorAll('h2,h3,h4')).filter((node) => node.querySelectorAll(':scope > .heading-anchor').length > 1).length,
      }));
      assert.equal(counts.nestedCode, 0);
      assert.equal(counts.repeatedLinks, 0);
      if (previous) assert.deepEqual(counts, previous);
      previous = counts;
      file = join(value.directory, `saved-${pass}.html`);
      writeFileSync(file, await current.page.content());
      await clean(current);
      await current.page.close();
    }
    await context.close();
    const finished = await open(await contextFor(browser), value.paper);
    const before = await finished.page.locator('.code-panel').count();
    const saved = join(value.directory, 'finished-saved.html');
    writeFileSync(saved, await finished.page.content());
    const reopened = await open(await contextFor(browser), saved);
    assert.equal(await reopened.page.locator('.code-panel').count(), before);
    assert.equal(await reopened.page.locator('details,footer,.reader-section-controls').count(), 0);
    await clean(finished);
    await clean(reopened);
  }
});

test('resizing local and actual sandboxed srcdoc papers emits no window errors; fragments stay in the frame', options, async (t) => {
  const browser = await browserFor(t);
  for (const template of layouts) {
    const value = fixture(t, 'architecture-and-convergence', { template });
    for (const embedded of [false, true]) {
      const context = await contextFor(browser);
      const result = await open(context, value.paper), { page } = result;
      let target = page;
      if (embedded) {
        await page.route('http://127.0.0.1/paper-preview', (route) => route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><iframe sandbox="allow-scripts" style="width:1100px;height:900px"></iframe>',
        }));
        await page.goto('http://127.0.0.1/paper-preview');
        await page.locator('iframe').evaluate((node, source) => { node.srcdoc = source; }, readFileSync(value.paper, 'utf8'));
        await page.waitForTimeout(200);
        target = page.frames().find((frame) => frame.url().startsWith('about:srcdoc'));
        assert(target, 'use a real opaque srcdoc frame, not setContent');
        await target.locator('#paper').waitFor();
      }
      assert.equal(await target.locator('#fixture-diagram .dg-viewport').count(), 1, 'exercise a mounted, observed diagram');
      for (const width of [800, 640, 960, 520, 1040, 390, 720, 1040]) {
        await target.locator('#paper').evaluate((node, width) => {
          node.style.maxWidth = `${width}px`; node.style.width = `${width}px`;
        }, width);
        await page.waitForTimeout(70);
      }
      await target.locator('a[href="#deep-target"]').click();
      assert(target.url().endsWith('#deep-target'), target.url());
      if (embedded) {
        assert(target.url().startsWith('about:srcdoc'));
        assert.equal(page.frames().length, 2);
        assert.equal(page.url(), 'http://127.0.0.1/paper-preview');
      }
      const diagram = target.locator('#fixture-diagram');
      await diagram.getByRole('button', { name: /expand/i }).first().click();
      assert.equal(await target.locator('dialog[open]').count(), 1);
      await page.keyboard.press('Escape');
      await clean(result, target);
      await context.close();
    }
  }
});

test('phone diagrams retain full fit, pinch and expanded view, with a vertical phase roadmap', options, async (t) => {
  const browser = await browserFor(t);
  const context = await contextFor(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const result = await open(context, atlas), { page } = result;
  await reveal(page, '#component-example-diagram-overview');
  const viewport = page.locator('#component-example-diagram-overview .dg-viewport').first();
  await viewport.scrollIntoViewIfNeeded();
  const box = await viewport.boundingBox();
  assert(box.width <= 390 && box.height > 100, JSON.stringify(box));
  const svg = viewport.locator('svg').first();
  assert(await svg.evaluate((node) => {
    const content = node.getBBox(), camera = node.viewBox.baseVal;
    return camera.x <= content.x && camera.y <= content.y &&
      camera.x + camera.width >= content.x + content.width && camera.y + camera.height >= content.y + content.height;
  }), 'the initial camera contains the complete overview');
  const before = await svg.getAttribute('viewBox'), session = await context.newCDPSession(page);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 35, y, id: 1 }, { x: x + 35, y, id: 2 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 70, y, id: 1 }, { x: x + 70, y, id: 2 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.notEqual(await svg.getAttribute('viewBox'), before);
  await page.locator('#component-example-diagram-overview').getByRole('button', { name: /expand/i }).first().click();
  const dialog = page.locator('dialog[open]').first();
  assert.equal(await dialog.count(), 1);
  assert((await dialog.boundingBox()).width <= 390);
  await page.keyboard.press('Escape');
  await reveal(page, '#component-horizontal-roadmap');
  const stages = await page.locator('#component-horizontal-roadmap .hr-stage').evaluateAll((nodes) =>
    nodes.filter((node) => node.getBoundingClientRect().height > 0).map((node) => {
      const box = node.getBoundingClientRect(); return { x: box.x, y: box.y };
    }));
  assert(stages.length > 1);
  assert(stages[1].y > stages[0].y);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(100);
  await clean(result);
});

test('native content and source permalinks work without JavaScript; keyboard and print remain readable', options, async (t) => {
  const browser = await browserFor(t);
  for (const template of layouts) {
    const value = fixture(t, 'delivery-roadmap', { palette: 'forest', template });
    const plain = await open(await contextFor(browser, { javaScriptEnabled: false, viewport: { width: 320, height: 740 } }), value.paper);
    assert.equal(await plain.page.locator('#terminology dt').count(), 1);
    assert(await plain.page.locator('#deep-target').isVisible());
    await plain.page.locator('a[href="#deep-target"]').click();
    assert.equal(new URL(plain.page.url()).hash, '#deep-target');
    assert.match(await plain.page.locator('body').evaluate((node) => getComputedStyle(node).fontFamily), /Georgia/);
    const result = await open(await contextFor(browser, { reducedMotion: 'reduce', viewport: { width: 430, height: 932 } }), value.paper);
    await result.page.keyboard.press('Tab');
    assert.equal(await result.page.locator(':focus').getAttribute('href'), '#paper');
    await result.page.keyboard.press('Enter');
    assert.equal(new URL(result.page.url()).hash, '#paper');
    await result.page.emulateMedia({ media: 'print' });
    assert(await result.page.locator('#paper').isVisible());
    assert(await result.page.locator('#deep-target').isVisible());
    await clean(result);
  }
});

test('Product story examples use working keyboard tabs and stay labelled as synthetic', options, async (t) => {
  const browser = await browserFor(t);
  const result = await open(await contextFor(browser), join(base, 'assets', 'product-story.html'));
  await reveal(result.page, '#component-example-story-product-concept');
  await result.page.locator('#story-tab-author').focus();
  await result.page.keyboard.press('ArrowRight');
  assert.equal(await result.page.locator('#story-tab-evidence').getAttribute('aria-selected'), 'true');
  assert(await result.page.locator('#story-panel-evidence').isVisible());
  assert.match(await result.page.locator('#story-panel-evidence').innerText(), /synthetic sample evidence/);
  await clean(result);
});
