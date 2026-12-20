// Probe every screen of a running real server: signs in, opens each screen, and reports every /api
// response of 400 or above, console errors, page errors and horizontal overflow. Used while wiring the
// web app to the real API; the e2e suite in tests/e2e is the lasting check.
//   node web/scripts/live-probe.mjs [base] [role] [project]
import { chromium } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Playwright's own build if installed, else the newest headless shell already on this machine (no download). */
function executablePath() {
  if (existsSync(chromium.executablePath())) return undefined;
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const dirs = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : [];
  for (const d of dirs) { const exe = join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'); if (existsSync(exe)) return exe; }
  return undefined;
}

const BASE = process.argv[2] ?? 'http://localhost:4874';
const ROLE = process.argv[3] ?? 'admin';
const KEY = process.argv[4] ?? 'HEFI';
const PW = process.env.FORGE_DEMO_PASSWORD ?? 'web-live-pass';
const screens = (process.env.SCREENS ?? 'intake,understand,quality,design,backlog,tests,documents,plan,jira,automation,progress,change,governance').split(',');

const browser = await chromium.launch({ executablePath: executablePath() });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const problems = [];
let where = 'login';
page.on('console', (m) => { if (m.type() === 'error') problems.push(`[${where}] console: ${m.text().slice(0, 300)}`); });
page.on('pageerror', (e) => problems.push(`[${where}] pageerror: ${e.message.slice(0, 300)}`));
page.on('response', async (r) => {
  if (!r.url().includes('/api/') || r.status() < 400) return;
  let body = '';
  try { body = (await r.text()).slice(0, 200); } catch { /* gone */ }
  problems.push(`[${where}] ${r.request().method()} ${r.url().replace(BASE, '')} -> ${r.status()} ${body}`);
});

await page.goto(`${BASE}/#/login`);
await page.fill('#u', ROLE); await page.fill('#pw', PW);
await page.click('button[type=submit]');
await page.waitForURL(/#\/projects/, { timeout: 15000 }).catch(() => problems.push('login did not reach #/projects'));
await page.waitForTimeout(1500);
const texts = {};
for (const s of [...screens.map((x) => `#/p/${KEY}/${x}`), '#/projects', '#/settings/provider', '#/settings/users', '#/settings/jira', '#/settings/about']) {
  where = s;
  await page.evaluate((h) => { location.hash = h; }, s);
  await page.waitForTimeout(2500);
  const info = await page.evaluate(() => {
    const over = document.documentElement.scrollWidth > innerWidth + 1;
    const work = document.querySelector('.work-scroll');
    const wover = work && work.scrollWidth > work.clientWidth + 1;
    const states = [...document.querySelectorAll('.state')].map((e) => e.textContent?.trim().slice(0, 160));
    return { over, wover, states, h1: document.querySelector('h1')?.textContent };
  });
  texts[s] = info;
  if (info.over || info.wover) problems.push(`[${s}] horizontal overflow`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${s.replace(/[#/]+/g, '_')}.png` });
}
console.log(JSON.stringify(texts, null, 1));
console.log(`\n${problems.length} problem(s):\n` + [...new Set(problems)].join('\n'));
await browser.close();
