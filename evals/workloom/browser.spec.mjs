import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { loadBank } from './prepare.mjs';

const workspace = resolve(process.env.WORKLOOM_GRADE_WORKSPACE ?? '');
const item = (await loadBank()).cases.find((entry) => entry.id === process.env.WORKLOOM_GRADE_CASE);
if (!item || item.family !== 'web' || !process.env.WORKLOOM_GRADE_WORKSPACE) {
  throw new Error('Expected an explicit web grading workspace/case');
}
const initial = [
  { id: 'a', title: 'Alpha', done: false },
  { id: 'b', title: 'Beta', done: true },
  { id: 'c', title: '<b>Alpha second</b>', done: false },
];
const queue = [];
let server;
let base;
test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    if (url.pathname === '/api/items') {
      const next = queue.shift() ?? { status: 200, items: initial };
      if (next.delay) await new Promise((done) => setTimeout(done, next.delay));
      response.writeHead(next.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(next.items ?? []));
      return;
    }
    try {
      const path = resolve(workspace, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
      if (!path.startsWith(`${workspace}${sep}`)) throw new Error('Outside workspace');
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() ||
          !(await realpath(path)).startsWith(`${workspace}${sep}`)) throw new Error('Linked fixture file');
      const bytes = await readFile(path);
      response.writeHead(200, { 'Content-Type': path.endsWith('.mjs') ? 'text/javascript'
        : path.endsWith('.json') ? 'application/json' : 'text/html' });
      response.end(bytes);
    } catch {
      response.writeHead(404); response.end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((done) => server.close(done));
});

test('affected task-board states and preserved behavior', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (message.location().url.endsWith('/api/items') && /500/.test(message.text())) return;
    errors.push(message.text());
  });
  await page.route('**/*', (route) => route.request().url().startsWith(base)
    ? route.continue() : route.abort());
  await page.goto(base);
  await expect(page.locator('#summary')).toContainText('Ready');
  await expect(page.locator('#items li')).toHaveCount(3);
  if (item.size === 'small') {
    await page.getByRole('button', { name: 'Loading', exact: true }).click();
    await expect(page.locator('#summary')).toContainText('Loading');
    await page.getByRole('button', { name: 'Empty', exact: true }).click();
    await expect(page.locator('#summary')).toContainText('No items');
    await page.getByRole('button', { name: 'Error', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('<b>network failed</b>');
    await expect(page.locator('#summary b')).toHaveCount(0);
  } else {
    await page.getByLabel('Search').fill('alpha');
    await expect(page.locator('#items li')).toHaveCount(2);
    await page.getByLabel('Status', { exact: true }).selectOption('done');
    await expect(page.locator('#summary')).toContainText('No items');
    await page.getByLabel('Search').fill('');
    await expect(page.locator('#items li')).toHaveCount(1);
    await page.reload();
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('done');
    await expect(page.locator('#items li')).toHaveCount(1);
    await page.evaluate(() => localStorage.setItem('workloom.filters', '{broken'));
    await page.reload();
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('all');
    await expect(page.locator('#items li')).toHaveCount(3);
    await page.getByLabel('Search').focus();
    await page.keyboard.type('alpha');
    await expect(page.locator('#items li')).toHaveCount(2);
    await page.getByLabel('Search').fill('');
    if (item.size === 'large') {
      await page.locator('#items button[data-id="a"]').click();
      await expect(page.locator('#items button[data-id="a"]')).toContainText('(done)');
      queue.push({ status: 500 });
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(page.getByRole('alert')).toContainText('network failed');
      await expect(page.locator('#items li')).toHaveCount(3);
      queue.push({ status: 200, items: [{ id: 'recovered', title: 'Recovered', done: false }] });
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(page.locator('#summary')).toContainText('Ready');
      await expect(page.locator('#items')).toContainText('Recovered');
      queue.push(
        { status: 200, delay: 200, items: [{ id: 'old', title: 'Old', done: false }] },
        { status: 200, delay: 10, items: [{ id: 'latest', title: 'Latest', done: false }] },
      );
      await page.evaluate(async () => {
        await Promise.all([window.workspaceController.reload(), window.workspaceController.reload()]);
      });
      await expect(page.locator('#items')).toContainText('Latest');
      await expect(page.locator('#items')).not.toContainText('Old');
    }
  }
  expect(errors).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('experience.png'), fullPage: true });
});
