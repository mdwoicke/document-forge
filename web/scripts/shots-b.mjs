// Screenshot tour of stages 4 to 6 (Design, Backlog, Test cases and the coverage map) against the dev mock.
//   cd web && npx vite --port 4871 --mode mock
//   BASE=http://localhost:4871 node scripts/shots-b.mjs [filter]   -> web/shots/b-*.png and a summary
// Sets localStorage['forge.mock.hv'] = 'tests', which gives the mock Harborview project its design,
// backlog and test graph (see fixtures.ts hvdApply). Fails (exit 1) on console errors or horizontal overflow.
import { chromium } from '@playwright/test';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://localhost:4871';
const OUT = fileURLToPath(new URL('../shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const only = process.argv[2];
const problems = [];
const sizes = [{ w: 1440, h: 900 }, { w: 1024, h: 700 }];
const themes = ['light', 'dark'];
const FLAG = { 'forge.mock.hv': 'tests' };

async function newPage(browser, theme, size, storage = FLAG) {
  const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${theme} ${size.w}: console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${theme} ${size.w}: page error: ${e.message}`));
  return { ctx, page };
}
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(500); };
async function shot(page, name, tag) {
  if (only && !name.includes(only)) return;
  await page.waitForTimeout(250);
  const over = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page ${document.documentElement.scrollWidth}>${innerWidth}`);
    const work = document.querySelector('.work-scroll');
    if (work && work.scrollWidth > work.clientWidth + 1) out.push(`work ${work.scrollWidth}>${work.clientWidth}`);
    return out;
  });
  if (over.length) problems.push(`${tag} ${name}: horizontal overflow (${over.join(', ')})`);
  await page.screenshot({ path: `${OUT}b-${tag}-${name}.png` });
}
async function login(page, user = 'author') {
  await page.goto(`${BASE}/#/login`);
  await page.waitForSelector('#u');
  await page.fill('#u', user); await page.fill('#pw', 'forge-demo-pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('.project-list, .state', { timeout: 10000 });
}
// select a tree item: scroll it into view inside the tree only, then click it
const pick = async (page, id) => {
  await page.evaluate((i) => { const el = document.querySelector(`[data-tree-id="${i}"]`); const t = document.querySelector('.bl-tree'); if (el && t) t.scrollTop += el.getBoundingClientRect().top - t.getBoundingClientRect().top - 80; }, id);
  await page.click(`[data-tree-id="${id}"] .bl-title`);
  await page.waitForTimeout(200);
};
const scrollTo = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s); const work = document.querySelector('.work-scroll');
  if (!el || !work) return;
  work.scrollTop += el.getBoundingClientRect().top - work.getBoundingClientRect().top - 16;
}, sel);
async function launch() {
  try { return await chromium.launch(); }
  catch (e) {
    const root = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright');
    const dirs = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : [];
    for (const d of dirs) {
      const exe = join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
      if (existsSync(exe)) { console.log(`Using ${d}`); return chromium.launch({ executablePath: exe }); }
    }
    throw e;
  }
}

const browser = await launch();
try {
  for (const theme of themes) for (const size of sizes) {
    const tag = `${theme}-${size.w}`;
    const { ctx, page } = await newPage(browser, theme, size);
    await login(page);

    // ---- Stage 4, Design: every tab
    await go(page, '#/p/HEFI/design'); await page.waitForSelector('.capmap-row');
    await shot(page, '40-design-capabilities', tag);
    for (const [id, wait, n] of [['components', 'table.table tbody tr[data-trace-id]', '41'], ['interfaces', '.if-card', '42'], ['data', 'table.table tbody tr[data-trace-id]', '43'], ['mappings', 'table.table tbody tr[data-trace-id]', '44'], ['flows', '.flow-card', '45'], ['risks', '.risk-card', '46'], ['glossary', '.gl-row', '47']]) {
      await page.click(`#dz-tab-${id}`); await page.waitForSelector(wait);
      if (id === 'flows') {
        await page.waitForSelector('.mermaid-box svg, .flow-card .state.error', { timeout: 15000 });
        await scrollTo(page, '.flow-card'); await page.waitForTimeout(300);
      }
      await shot(page, `${n}-design-${id}`, tag);
      if (id === 'flows') { await scrollTo(page, '.flow-table'); await shot(page, '45b-design-flow-steps', tag); }
      if (id === 'data') { await page.selectOption('#dd-rec', { index: 3 }); await page.waitForTimeout(200); await shot(page, '43b-design-data-trailer', tag); }
      if (id === 'mappings') { await page.click('.segmented button:nth-child(2)'); await page.waitForTimeout(200); await shot(page, '44b-design-mappings-changed', tag); }
    }
    await page.click('#dz-tab-components'); await page.waitForSelector('tr[data-trace-id="CMP-04"]');
    await page.click('tr[data-trace-id="CMP-04"] td:nth-child(2)'); await page.waitForSelector('.lineage .chip', { timeout: 5000 }).catch(() => problems.push(`${tag}: no lineage after tracing CMP-04`));
    await page.waitForTimeout(400); await shot(page, '41b-design-component-trace', tag);
    await page.keyboard.press('Escape');
    await page.click('button[aria-label="Edit CMP-04"]'); await page.waitForSelector('.drawer'); await shot(page, '41c-design-component-edit', tag);
    await page.keyboard.press('Escape');

    // ---- Stage 5, Backlog
    await go(page, '#/p/HEFI/backlog'); await page.waitForSelector('.bl-node');
    await pick(page, 'STO-010'); await page.waitForTimeout(250);
    await shot(page, '50-backlog-tree', tag);
    await pick(page, 'STO-007'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(250);
    await shot(page, '50b-backlog-keyboard', tag);
    await page.click('.fchip:nth-of-type(1)'); await page.waitForTimeout(250); await shot(page, '51-backlog-filter-invest', tag);
    await page.click('.fchip:nth-of-type(1)');
    await pick(page, 'FEA-05'); await page.waitForTimeout(200); await shot(page, '52-backlog-feature', tag);
    await pick(page, 'STO-014'); await page.click('.bl-dhead button:has-text("Edit")'); await page.waitForSelector('.bl-edit'); await shot(page, '53-backlog-edit', tag);
    await page.click('.bl-edit button:has-text("Cancel")');
    await page.click('.segmented button:has-text("Split view")'); await page.waitForSelector('.sv-card'); await shot(page, '54-backlog-split', tag);
    await scrollTo(page, '.splitv-lanes'); await shot(page, '54b-backlog-split-cards', tag);
    await page.click('.segmented button:has-text("Backlog")'); await page.waitForSelector('.bl-node');
    await pick(page, 'STO-018');
    await page.keyboard.press('g'); await page.waitForSelector('.groom'); await shot(page, '55-backlog-grooming', tag);
    await page.keyboard.press('1'); await page.keyboard.press('3'); await page.waitForTimeout(500); await page.keyboard.press('n'); await page.waitForTimeout(300);
    await shot(page, '55b-backlog-grooming-next', tag);
    await page.keyboard.press('Escape'); await page.waitForSelector('.bl-split');
    await page.click('.page-head button:has-text("Settings")'); await page.waitForSelector('.drawer'); await shot(page, '56-backlog-settings', tag);
    await page.keyboard.press('Escape');

    // ---- Stage 6, Test cases and coverage
    await go(page, '#/p/HEFI/tests'); await page.waitForSelector('table.table tbody tr[data-trace-id]');
    await shot(page, '60-tests-cases', tag);
    await page.click('button[aria-label="Open TC-0006"]'); await page.waitForSelector('.drawer .tc-detail'); await shot(page, '61-tests-detail', tag);
    await page.click('.drawer button:has-text("Edit")'); await page.waitForSelector('.tc-step-edit'); await shot(page, '62-tests-edit', tag);
    await page.keyboard.press('Escape');
    await page.click('#tc-tab-coverage'); await page.waitForSelector('.cov-grid'); await shot(page, '63-tests-coverage', tag);
    await scrollTo(page, '.cov-orphans'); await shot(page, '63b-tests-coverage-orphans', tag);
    await scrollTo(page, '.cov-grid');
    await page.click('.cov-cell.gap[data-c="2"] >> nth=0'); await page.waitForSelector('.drawer .cov-item'); await shot(page, '64-tests-coverage-gap', tag);
    await page.keyboard.press('Escape');
    await ctx.close();
  }

  // viewer role: every edit control is disabled with its reason; grooming still readable
  {
    const { ctx, page } = await newPage(browser, 'light', sizes[0]);
    await login(page, 'viewer');
    await go(page, '#/p/HEFI/backlog'); await page.waitForSelector('.bl-node');
    await pick(page, 'STO-010'); await shot(page, '70-viewer-backlog', 'light-1440');
    await go(page, '#/p/HEFI/tests'); await page.waitForSelector('#tc-tab-coverage'); await page.click('#tc-tab-coverage'); await page.waitForSelector('.cov-grid');
    await page.click('.cov-cell.gap[data-c="2"] >> nth=0'); await page.waitForSelector('.drawer .cov-item'); await shot(page, '71-viewer-coverage-gap', 'light-1440');
    await ctx.close();
  }
  // default mock (no flag): Harborview design is locked, Saltmarsh's thin graph still renders
  {
    const { ctx, page } = await newPage(browser, 'light', sizes[0], {});
    await login(page);
    await go(page, '#/p/HEFI/design'); await page.waitForSelector('.state'); await shot(page, '80-design-locked', 'light-1440');
    await go(page, '#/p/SCSF/backlog'); await page.waitForSelector('.bl-node, .state'); await shot(page, '81-saltmarsh-backlog', 'light-1440');
    await go(page, '#/p/SCSF/tests'); await page.waitForSelector('table.table, .state'); await shot(page, '82-saltmarsh-tests', 'light-1440');
    await go(page, '#/p/SCSF/design'); await page.waitForSelector('.capmap, .state'); await shot(page, '83-saltmarsh-design', 'light-1440');
    await ctx.close();
  }
} finally {
  await browser.close();
}
if (problems.length) { console.log(`\n${problems.length} problem(s):\n${[...new Set(problems)].join('\n')}`); process.exit(1); }
console.log('All shots taken; no console errors or overflow.');
