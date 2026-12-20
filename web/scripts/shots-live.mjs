// Screenshots of every screen against a running real server, light and dark at 1440x900, into
// web/shots/live/. The project should have been taken through the pipeline first (for example with
// scripts/drive.ts --provider mock --load-sample, then a few result uploads).
//   node web/scripts/shots-live.mjs [base] [project]
// FORGE_DEMO_PASSWORD signs in as admin. Nothing is downloaded: the browser is Playwright's own build or
// the newest headless shell already installed.
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function executablePath() {
  if (existsSync(chromium.executablePath())) return undefined;
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const dirs = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : [];
  for (const d of dirs) { const exe = join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'); if (existsSync(exe)) return exe; }
  return undefined;
}

const BASE = process.argv[2] ?? 'http://localhost:4874';
const KEY = process.argv[3] ?? 'HEFI';
const PW = process.env.FORGE_DEMO_PASSWORD ?? 'web-live-pass';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'shots', 'live');
mkdirSync(OUT, { recursive: true });

/** [file name, hash, optional step after the page settles] */
const SHOTS = [
  ['01-projects', '#/projects'],
  ['02-intake', `#/p/${KEY}/intake`],
  ['03-understand', `#/p/${KEY}/understand`],
  ['04-understand-trace', `#/p/${KEY}/understand`, async (p) => { await p.locator('tr[data-trace-id^="REQ-"] td').nth(2).click(); await p.waitForSelector('.lineage .chip'); }],
  ['05-quality', `#/p/${KEY}/quality`],
  ['06-quality-questions', `#/p/${KEY}/quality`, async (p) => { await p.getByRole('tab', { name: /Open questions/ }).click(); }],
  ['07-design', `#/p/${KEY}/design`],
  ['08-backlog', `#/p/${KEY}/backlog`],
  ['09-tests', `#/p/${KEY}/tests`],
  ['10-tests-coverage', `#/p/${KEY}/tests`, async (p) => { await p.getByRole('tab', { name: /Coverage/ }).click(); }],
  ['11-documents', `#/p/${KEY}/documents`],
  ['12-tech-spec', `#/p/${KEY}/documents/tech-spec`],
  ['13-plan', `#/p/${KEY}/plan`],
  ['14-jira', `#/p/${KEY}/jira`],
  ['15-jira-push', `#/p/${KEY}/jira`, async (p) => { await p.getByRole('tab', { name: 'Push to Jira' }).click(); }],
  ['16-automation', `#/p/${KEY}/automation`],
  ['17-progress', `#/p/${KEY}/progress`],
  ['18-change', `#/p/${KEY}/change`],
  ['19-governance', `#/p/${KEY}/governance`],
  ['20-settings-provider', '#/settings/provider'],
  ['21-settings-users', '#/settings/users'],
  ['22-settings-jira', '#/settings/jira'],
  ['23-settings-about', '#/settings/about'],
  ['24-palette', `#/p/${KEY}/backlog`, async (p) => { await p.keyboard.press('Control+k'); await p.keyboard.type('REQ-01'); }],
];

const browser = await chromium.launch({ executablePath: executablePath() });
for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('forge.theme', t); } catch { /* private mode */ } }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/#/login`);
  await page.fill('#u', 'admin'); await page.fill('#pw', PW);
  await page.click('button[type=submit]');
  await page.waitForURL(/#\/projects/);
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  for (const [name, hash, step] of SHOTS) {
    await page.goto(`${BASE}/${hash}`);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(900);
    if (step) { try { await step(page); await page.waitForTimeout(700); } catch (e) { console.log(`${name}: ${e.message.split('\n')[0]}`); } }
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
      const btn = page.getByRole('button', { name: `Switch to the ${theme} theme` });
      if (await btn.count()) { await btn.click(); await page.waitForTimeout(300); }
    }
    await page.screenshot({ path: join(OUT, `${theme}-${name}.png`) });
  }
  await ctx.close();
}
await browser.close();
console.log(`Saved ${SHOTS.length * 2} screenshots to ${OUT}`);
