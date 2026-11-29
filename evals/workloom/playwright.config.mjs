import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { home } from './prepare.mjs';

export default defineConfig({
  testDir: home,
  testMatch: 'browser.spec.mjs',
  workers: 1,
  retries: 0,
  timeout: 25000,
  use: { browserName: 'chromium', headless: true },
  outputDir: join(process.env.WORKLOOM_GRADE_ARTIFACTS ?? join(home, '.generated', 'browser-artifacts'),
    process.env.WORKLOOM_GRADE_CASE ?? 'unknown', randomUUID()),
});
