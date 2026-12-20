// Screenshot tour of Jira, Automation, Test progress and Change against the dev mock.
//   cd web && npx vite --port 4873 --mode mock
//   node scripts/shots-d.mjs [filter]            -> web/shots/<theme>-<width>-d-*.png and a summary
// Mock flags used: forge.mock.delivered (Harborview delivered through Automation), forge.mock.runs
// (recorded result runs loaded), forge.mock.jira (down | unset). Fails on console errors or overflow.
import { chromium } from '@playwright/test';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://localhost:4873';
const OUT = fileURLToPath(new URL('../shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const only = process.argv[2];
const sizesArg = process.env.SIZES; // e.g. "1440" to run one size
const problems = [];
const sizes = [{ w: 1440, h: 900 }, { w: 1024, h: 700 }].filter((s) => !sizesArg || sizesArg.split(',').includes(String(s.w)));
const themes = (process.env.THEMES ?? 'light,dark').split(',');

async function launch() {
  try { return await chromium.launch(); }
  catch (e) {
    const root = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright');
    const dirs = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : [];
    for (const d of dirs) {
      const exe = join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
      if (existsSync(exe)) return chromium.launch({ executablePath: exe });
    }
    throw e;
  }
}
async function newPage(browser, theme, size, storage) {
  const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addInitScript((s) => {
    for (const k of ['forge.mock.delivered', 'forge.mock.runs', 'forge.mock.jira']) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
  }, { 'forge.theme': theme, ...storage });
  const page = await ctx.newPage();
  const tag = `${theme}-${size.w}`;
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag}: console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${tag}: page error: ${e.message}`));
  return { ctx, page, tag };
}
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(500); };
const want = (name) => !only || name.includes(only);
async function shot(page, tag, name, opts = {}) {
  await page.waitForTimeout(opts.wait ?? 350);
  // A click can scroll an outer container; put the shell back where a person would see it.
  await page.evaluate(() => { window.scrollTo(0, 0); let el = document.querySelector('.work-scroll')?.parentElement; while (el) { el.scrollTop = 0; el.scrollLeft = 0; el = el.parentElement; } });
  const over = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page ${document.documentElement.scrollWidth}>${innerWidth}`);
    const work = document.querySelector('.work-scroll');
    if (work && work.scrollWidth > work.clientWidth + 1) out.push(`work ${work.scrollWidth}>${work.clientWidth}`);
    return out;
  });
  if (over.length) problems.push(`${tag} ${name}: horizontal overflow (${over.join(', ')})`);
  await page.screenshot({ path: `${OUT}${tag}-d-${name}.png` });
}
async function login(page, user = 'admin') {
  await page.goto(`${BASE}/#/login`);
  await page.waitForSelector('#u');
  await page.fill('#u', user); await page.fill('#pw', 'forge-demo-pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('.project-list, .state', { timeout: 10000 });
}
/** Scroll the work area so the element is near the top. */
async function scrollTo(page, sel, offset = 24) {
  await page.evaluate(([s, o]) => {
    const el = document.querySelector(s); const work = document.querySelector('.work-scroll');
    if (el && work) work.scrollTop += el.getBoundingClientRect().top - work.getBoundingClientRect().top - o;
  }, [sel, offset]);
  await page.waitForTimeout(200);
}

const browser = await launch();
try {
  for (const theme of themes) for (const size of sizes) {
    // ---------------- Test progress ----------------
    if (want('progress')) {
      const { ctx, page, tag } = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.runs': '9' });
      await login(page);
      await go(page, '#/p/HEFI/progress'); await page.waitForSelector('.verdict');
      await page.waitForTimeout(500); await page.click('.crit.bad >> nth=0'); await page.waitForSelector('.evidence.pinned');
      await shot(page, tag, 'progress-notready-evidence');
      await page.keyboard.press('Escape'); await page.hover('.vphrase >> nth=0'); await shot(page, tag, 'progress-verdict-phrase');
      await scrollTo(page, '.exec'); await shot(page, tag, 'progress-burnup');
      await page.click('[role=tab]:has-text("Failures")'); await scrollTo(page, '.fail-list');
      await page.click('.fail-item >> nth=0'); await page.waitForTimeout(700);
      await shot(page, tag, 'progress-failed-trace', { wait: 600 });
      await page.keyboard.press('Escape');
      await page.click('.fail-item button:has-text("Raise defect") >> nth=0'); await page.waitForSelector('#def-title');
      await shot(page, tag, 'progress-raise-defect');
      await page.keyboard.press('Escape');
      await page.click('[role=tab]:has-text("Flaky")'); await scrollTo(page, '[role=tablist]'); await shot(page, tag, 'progress-flaky-blocked');
      await page.click('[role=tab]:has-text("Record")'); await page.waitForSelector('.manual-grid');
      await scrollTo(page, '.manual-grid', 120);
      await page.focus('.mcell >> nth=0'); await page.keyboard.press('p'); await page.keyboard.press('p'); await page.keyboard.press('f'); await page.keyboard.press('b');
      await page.keyboard.type('Test environment password expired; ticket ENV-2231');
      await shot(page, tag, 'progress-manual-grid');
      await scrollTo(page, '.dropzone', 60); await shot(page, tag, 'progress-ingestion');
      await scrollTo(page, '.dl', 60); await shot(page, tag, 'progress-endpoint');
      await ctx.close();

      const r = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.runs': '12' });
      await login(r.page); await go(r.page, '#/p/HEFI/progress'); await r.page.waitForSelector('.verdict.ready');
      await r.page.waitForTimeout(500); await r.page.click('.crit >> nth=4'); await shot(r.page, r.tag, 'progress-ready');
      await r.ctx.close();

      const n = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.runs': '0' });
      await login(n.page); await go(n.page, '#/p/HEFI/progress'); await n.page.waitForSelector('.verdict.nodata');
      await shot(n.page, n.tag, 'progress-nodata');
      await n.ctx.close();
    }

    // ---------------- Jira ----------------
    if (want('jira')) {
      const { ctx, page, tag } = await newPage(browser, theme, size, { 'forge.mock.delivered': '1' });
      await login(page);
      await go(page, '#/p/HEFI/jira'); await page.waitForSelector('.jira-preview tbody tr');
      await shot(page, tag, 'jira-export');
      await scrollTo(page, '.import-steps', 80); await shot(page, tag, 'jira-import-steps');
      await page.click('[role=tab]:has-text("Push to Jira")'); await page.waitForSelector('.conn.ok');
      await scrollTo(page, '.map-grid', 140); await shot(page, tag, 'jira-mapping');
      await page.click('button:has-text("Run a dry run")'); await page.waitForSelector('.plan-tree');
      await page.click('.chg-toggle >> nth=0'); await page.waitForTimeout(200);
      await scrollTo(page, '.dry', 40); await shot(page, tag, 'jira-dry-run');
      await page.click('button:has-text("changes to Jira")'); await page.waitForSelector('.confirm-lead');
      await shot(page, tag, 'jira-confirm');
      await page.click('.dialog button:has-text("Create")'); await page.waitForSelector('.jlinked, .jira-issues', { timeout: 8000 });
      await page.waitForTimeout(600); await scrollTo(page, '.push-result', 80); await shot(page, tag, 'jira-push-result');
      await page.click('[role=tab]:has-text("Push history")'); await page.waitForSelector('.push-list');
      await shot(page, tag, 'jira-history');
      await page.click('button:has-text("Roll back the last push")'); await page.waitForSelector('.dialog .confirm-totals');
      await shot(page, tag, 'jira-rollback-dialog');
      await page.click('.dialog button:has-text("Delete")'); await page.waitForSelector('.callout:has-text("Rolled back")');
      await shot(page, tag, 'jira-rolled-back');
      await ctx.close();

      const u = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.jira': 'unset' });
      await login(u.page); await go(u.page, '#/p/HEFI/jira');
      await u.page.waitForSelector('[role=tab]:has-text("Push to Jira")'); await u.page.click('[role=tab]:has-text("Push to Jira")');
      await u.page.waitForSelector('.conn.bad'); await shot(u.page, u.tag, 'jira-not-set-up');
      await u.ctx.close();

      const d = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.jira': 'down' });
      await login(d.page); await go(d.page, '#/p/HEFI/jira');
      await d.page.waitForSelector('[role=tab]:has-text("Push to Jira")'); await d.page.click('[role=tab]:has-text("Push to Jira")');
      await d.page.waitForSelector('.conn.down'); await shot(d.page, d.tag, 'jira-unreachable');
      await d.ctx.close();

      const s = await newPage(browser, theme, size, {});
      await login(s.page); await go(s.page, '#/settings/jira'); await s.page.waitForSelector('#jira-site');
      await shot(s.page, s.tag, 'jira-settings');
      await s.ctx.close();
    }

    // ---------------- Automation ----------------
    if (want('automation')) {
      const { ctx, page, tag } = await newPage(browser, theme, size, { 'forge.mock.delivered': '1' });
      await login(page);
      await go(page, '#/p/HEFI/automation'); await page.waitForSelector('.code table');
      await shot(page, tag, 'automation-tree-file');
      await page.click('.tf:has-text(".feature") >> nth=0'); await page.waitForSelector('.code table'); await page.waitForTimeout(300);
      await shot(page, tag, 'automation-feature');
      await scrollTo(page, '.runit', 60); await shot(page, tag, 'automation-run-it');
      await ctx.close();
    }

    // ---------------- Change ----------------
    if (want('change')) {
      const { ctx, page, tag } = await newPage(browser, theme, size, { 'forge.mock.delivered': '1', 'forge.mock.runs': '9' });
      await login(page);
      await go(page, '#/p/HEFI/change'); await page.waitForSelector('.rp-start');
      await page.waitForSelector('button:has-text("Use the sample")', { timeout: 5000 }).catch(() => {});
      await shot(page, tag, 'change-start');
      await page.click('button:has-text("Use the sample")'); await page.waitForSelector('.rp-cols');
      if (!(await page.$('.ripple.arrive'))) problems.push(`${tag} change: the first-open arrival animation did not run`);
      await page.waitForTimeout(1300); await shot(page, tag, 'change-stale-set');
      await page.click('.rp-s.changed .rp-btn >> nth=0'); await shot(page, tag, 'change-selected-sentence');
      await page.keyboard.press('Escape');
      await scrollTo(page, '.rp-decide', 300); await shot(page, tag, 'change-approval');
      await page.click('button:has-text("Approve the ripple")'); await page.waitForSelector('.regen');
      await scrollTo(page, '.regen', 120); await shot(page, tag, 'change-approved');
      await page.click('button:has-text("Regenerate only what is stale")');
      await page.waitForSelector('.regen-step.running, .regen-step.review', { timeout: 8000 });
      await page.waitForTimeout(400); await scrollTo(page, '.regen', 120); await shot(page, tag, 'change-regenerating', { wait: 100 });
      await page.waitForSelector('.regen-step.review', { timeout: 20000 }).catch(() => {});
      await scrollTo(page, '.regen', 120); await shot(page, tag, 'change-regen-review');
      await ctx.close();

      // Upload path: a dropped Markdown file becomes version 2 and opens a ripple.
      const up = await newPage(browser, theme, size, { 'forge.mock.delivered': '1' });
      await login(up.page); await go(up.page, '#/p/HEFI/change'); await up.page.waitForSelector('.rp-start');
      await up.page.setInputFiles('.rp-start input[type=file]', { name: 'harborview-brd-v2.md', mimeType: 'text/markdown', buffer: Buffer.from('# Purpose\n\nThis document describes the business requirements for receiving daily eligibility files.\n\n# File receipt\n\nFiles arrive over the secure file transfer gateway between 5:00 PM and 10:00 PM Eastern.\n') });
      await up.page.waitForSelector('.rp-cols, .toast', { timeout: 8000 });
      await up.page.waitForTimeout(800); await shot(up.page, up.tag, 'change-uploaded');
      await up.ctx.close();
    }

    // ---------------- Roles ----------------
    if (want('roles')) {
      const r = await newPage(browser, theme, size, { 'forge.mock.delivered': '1' });
      await login(r.page, 'reviewer'); await go(r.page, '#/p/HEFI/jira');
      await r.page.waitForSelector('[role=tab]:has-text("Push to Jira")'); await r.page.click('[role=tab]:has-text("Push to Jira")');
      await r.page.waitForSelector('.conn.ok'); await r.page.click('button:has-text("Run a dry run")'); await r.page.waitForSelector('.plan-tree');
      await scrollTo(r.page, '.dry', 90); await r.page.hover('button:has-text("changes to Jira")'); await shot(r.page, r.tag, 'roles-reviewer-jira', { wait: 600 });
      await r.ctx.close();
      const v = await newPage(browser, theme, size, { 'forge.mock.delivered': '1' });
      await login(v.page, 'viewer'); await go(v.page, '#/p/HEFI/change'); await v.page.waitForSelector('.rp-start');
      await shot(v.page, v.tag, 'roles-viewer-change');
      await go(v.page, '#/p/HEFI/automation'); await v.page.waitForSelector('.runit');
      await scrollTo(v.page, '.runit', 60); await shot(v.page, v.tag, 'roles-viewer-automation');
      await v.ctx.close();
    }
  }
} finally {
  await browser.close();
}
if (problems.length) { console.log('Problems:\n' + [...new Set(problems)].join('\n')); process.exit(1); }
console.log('All screens captured without console errors or horizontal overflow.');
