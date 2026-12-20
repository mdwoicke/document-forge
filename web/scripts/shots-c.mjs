// Screenshot tour of stage 7 (Documents), stage 8 (Plan) and Governance against the dev mock.
//   cd web && node node_modules/vite/bin/vite.js --mode mock --port 4872 --strictPort
//   node scripts/shots-c.mjs [filter]          -> web/shots/c-*.png and a summary
// Sets localStorage['forge.mock.stage7'] = '1' so Harborview is advanced to the Documents stage.
// Fails (exit 1) on console errors or horizontal overflow, like scripts/shots.mjs.
import { chromium } from '@playwright/test';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://localhost:4872';
const OUT = fileURLToPath(new URL('../shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const only = process.argv[2];
const problems = [];
let count = 0;

const sizes = [{ w: 1440, h: 900 }, { w: 1024, h: 700 }];
const themes = ['light', 'dark'];

async function newPage(browser, theme, size) {
  const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { localStorage.setItem('forge.mock.stage7', '1'); });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${theme} ${size.w}: console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${theme} ${size.w}: page error: ${e.message}`));
  return { ctx, page };
}
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(500); };
async function shot(page, name, tag) {
  if (only && !name.includes(only) && tag !== only) return;
  await page.waitForTimeout(300);
  const over = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page ${document.documentElement.scrollWidth}>${innerWidth}`);
    const work = document.querySelector('.work-scroll');
    if (work && work.scrollWidth > work.clientWidth + 1) out.push(`work ${work.scrollWidth}>${work.clientWidth}`);
    return out;
  });
  if (over.length) problems.push(`${tag} ${name}: horizontal overflow (${over.join(', ')})`);
  await page.screenshot({ path: `${OUT}c-${tag}-${name}.png` });
  count++;
}
async function login(page, user = 'admin') {
  await page.goto(`${BASE}/#/login`);
  await page.waitForSelector('#u');
  await page.fill('#u', user); await page.fill('#pw', 'forge-demo-pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('.project-list, .state', { timeout: 10000 });
}
const esc = async (page) => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };
const scrollTo = async (page, sel) => { await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel); await page.waitForTimeout(350); };
const mermaidSettled = async (page) => { await page.waitForFunction(() => [...document.querySelectorAll('.mermaid-box')].every((b) => b.querySelector('svg') || b.closest('.state')), null, { timeout: 15000 }).catch(() => problems.push('mermaid did not finish rendering')); };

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
    if (only === 'actions' || only === 'scsf') break;
    const tag = `${theme}-${size.w}`;
    const { ctx, page } = await newPage(browser, theme, size);
    await login(page);

    // ---------- Documents ----------
    await go(page, '#/p/HEFI/documents'); await page.waitForSelector('.lib-card'); await shot(page, '01-library', tag);
    await scrollTo(page, '#dg-Testing'); await shot(page, '01b-library-groups', tag);

    await go(page, '#/p/HEFI/documents?doc=tech-spec'); await page.waitForSelector('.paper .blocks'); await mermaidSettled(page);
    await shot(page, '02-spec-reader', tag);
    // select a paragraph in section 3 and open its trace
    const sel = '[data-block-id="tech-spec:p:sec:SEC-03:b1"]';
    await scrollTo(page, sel); await page.click(sel); await page.waitForTimeout(700);
    await shot(page, '03-spec-trace', tag);
    await esc(page);
    // assumption and edited blocks
    await scrollTo(page, '[data-block-id="tech-spec:p:sec:SEC-07:b3"]'); await shot(page, '03b-spec-assumption', tag);
    // edit in progress
    const ed = '[data-block-id="tech-spec:p:sec:SEC-09:b1"]';
    await scrollTo(page, ed); await page.dblclick(ed); await page.waitForSelector('.blk-editor textarea');
    await page.keyboard.press('Control+End'); await page.keyboard.type(' The acknowledgement file name repeats the inbound file name with the suffix _ACK.');
    await shot(page, '04-edit', tag);
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    // conflict
    await scrollTo(page, '.blk-conflict'); await shot(page, '05a-conflict-block', tag);
    await page.click('.blk-conflict .blk-meta .linklike'); await page.waitForSelector('.dialog .diff'); await shot(page, '05-conflict', tag);
    await esc(page);
    // versions and compare
    await page.click('.reader-bar button:has-text("Versions")'); await page.waitForSelector('.drawer .version'); await shot(page, '06a-versions', tag);
    await page.click('.drawer .version:nth-child(3) button:has-text("Compare with current")'); await page.waitForSelector('.compare-row'); await shot(page, '06-compare', tag);
    await esc(page); await esc(page);
    // export menu
    await page.evaluate(() => document.querySelector('.work-scroll')?.scrollTo({ top: 0 }));
    await page.click('.reader-bar button:has-text("Export")'); await page.waitForSelector('.xmenu'); await shot(page, '07-export-menu', tag);
    await esc(page);
    // other documents
    await go(page, '#/p/HEFI/documents?doc=process-flows'); await page.waitForSelector('.paper .blocks'); await mermaidSettled(page); await shot(page, '08-process-flows', tag);
    await go(page, '#/p/HEFI/documents?doc=data-dictionary'); await page.waitForSelector('.paper .doc-table'); await shot(page, '09-data-dictionary', tag);
    await go(page, '#/p/HEFI/documents?doc=rtm'); await page.waitForSelector('.paper .doc-table'); await shot(page, '10-rtm', tag);
    await go(page, '#/p/HEFI/documents?doc=source-to-target'); await page.waitForSelector('.paper .doc-table'); await shot(page, '11-stale', tag);

    // ---------- Plan ----------
    await go(page, '#/p/HEFI/plan'); await page.waitForSelector('.sprint'); await shot(page, '20-plan-sprints', tag);
    await page.click('.plan-settings-line button'); await page.waitForSelector('.drawer'); await shot(page, '20b-plan-settings', tag); await esc(page);
    const tabs = [['release', 'Release', '.timeline svg'], ['deps', 'Dependencies', '.crit-chain'], ['raid', 'RAID', '.raid-tab'], ['raci', 'RACI', '.doc-excerpt'], ['ready', 'Ready and done', '.doc-excerpt'], ['ceremonies', 'Ceremonies', '.doc-excerpt'], ['status', 'Status', '.doc-excerpt'], ['update', 'Stakeholders', '.doc-excerpt']];
    let n = 21;
    for (const [id, label, wait] of tabs) {
      await page.click(`.tabs [role=tab]:has-text("${label}")`); await page.waitForSelector(wait); if (id === 'deps') await mermaidSettled(page);
      await shot(page, `${n++}-plan-${id}`, tag);
      if (id === 'raid') { await page.click('.raid-tab button[aria-label^="Edit RSK-02"]'); await page.waitForTimeout(250); await shot(page, `${n - 1}b-plan-raid-edit`, tag); await page.click('.raid-tab button:has-text("Cancel")'); }
    }

    // ---------- Governance ----------
    await go(page, '#/p/HEFI/governance'); await page.waitForSelector('.audit-what'); await shot(page, '40-gov-audit', tag);
    const gtabs = [['cards', 'Agent cards', '.agent-card'], ['evals', 'Evaluation set', '.eval-summary'], ['proposals', 'Regeneration proposals', '.gov-proposal, .state'], ['scrub', 'Scrub report', '.scrub-table'], ['use', 'Responsible use', '.use-card']];
    n = 41;
    for (const [id, label, wait] of gtabs) { await page.click(`.tabs [role=tab]:has-text("${label}")`); await page.waitForSelector(wait); await shot(page, `${n++}-gov-${id}`, tag); }

    await ctx.close();
  }

  // ---------- write paths, once (light, 1440): every action is asserted ----------
  if (!only || only === 'actions') {
    const tag = 'actions';
    const { ctx, page } = await newPage(browser, 'light', sizes[0]);
    const expect = async (what, fn) => { try { await fn(); } catch (e) { problems.push(`${tag}: ${what} failed: ${String(e.message).split('\n')[0]}`); } };
    const strip = () => page.locator('.lineage').first().innerText().catch(() => '');
    await login(page);
    // table rows trace their own requirement
    await go(page, '#/p/HEFI/documents?doc=rtm'); await page.waitForSelector('.paper .doc-table');
    await expect('trace a non-first table row', async () => { const row = page.locator('.paper .doc-table tbody tr').nth(3); const id = (await row.getAttribute('data-trace-id')); await row.click(); await page.waitForTimeout(600); if (!(await strip()).includes(id)) throw new Error(`strip does not show ${id}`); });
    await shot(page, '01-row-trace', tag); await esc(page);
    // list items trace their own requirement
    await go(page, '#/p/HEFI/documents?doc=tech-spec'); await page.waitForSelector('.paper .blocks');
    await expect('trace a list item', async () => { const li = page.locator('[data-block-id="tech-spec:list:sec:SEC-05:b2"] li').nth(2); await li.scrollIntoViewIfNeeded(); await li.click(); await page.waitForTimeout(600); if (!(await strip()).includes('REQ-007')) throw new Error('strip does not show REQ-007'); });
    await esc(page);
    // edit, save, revert
    const ed = '[data-block-id="tech-spec:p:sec:SEC-09:b2"]';
    await expect('edit and save a paragraph', async () => { await page.locator(ed).scrollIntoViewIfNeeded(); await page.dblclick(ed); await page.fill('.blk-editor textarea', 'Groups on the expedited schedule receive the acknowledgement within 4 hours of receipt, including weekends.'); await page.keyboard.press('Control+Enter'); await page.waitForSelector(`${ed} .blk-meta:has-text("Edited by")`, { timeout: 5000 }); });
    await shot(page, '02-edited', tag);
    await expect('revert the edit', async () => { await page.click(`${ed} .blk-meta .linklike`); await page.waitForSelector(`${ed} .blk-meta`, { state: 'detached', timeout: 5000 }); });
    await esc(page);
    // E starts an edit on the selected block
    await expect('E edits the selected block', async () => { const b = '[data-block-id="tech-spec:p:sec:SEC-10:b2"]'; await page.locator(b).scrollIntoViewIfNeeded(); await page.click(b); await page.focus(b); await page.keyboard.press('e'); await page.waitForSelector('.blk-editor textarea', { timeout: 4000 }); await page.keyboard.press('Escape'); });
    // conflict: keep mine
    await expect('keep mine on the conflict', async () => { await page.locator('.blk-conflict').scrollIntoViewIfNeeded(); await page.click('.blk-conflict .blk-meta .linklike'); await page.click('.dialog button:has-text("Keep mine")'); await page.waitForSelector('.blk-conflict', { state: 'detached', timeout: 5000 }); });
    // save a version, mark as reviewed, open read-only
    await page.evaluate(() => document.querySelector('.work-scroll')?.scrollTo({ top: 0 }));
    await expect('save a version', async () => { await page.click('.reader-bar button:has-text("Versions")'); await page.click('.drawer button:has-text("Save a version")'); await page.fill('.dialog textarea', 'Sent to the Ledgerline platform team for comment'); await page.click('.dialog button:has-text("Save version")'); await page.waitForSelector('.reader-bar button:has-text("Versions (3)")', { timeout: 5000 }); });
    await esc(page);
    await expect('mark as reviewed', async () => { await page.click('.reader-bar button:has-text("Mark as reviewed")'); await page.waitForSelector('.reader-bar button:has-text("Versions (4)")', { timeout: 5000 }); });
    await expect('open a version read-only', async () => { await page.click('.reader-bar button:has-text("Versions")'); await page.locator('.drawer button:has-text("Open read-only")').first().click(); await page.waitForSelector('.callout:has-text("You are reading version")', { timeout: 5000 }); });
    await shot(page, '03-read-only', tag);
    // the gate is open once the conflict is resolved
    await go(page, '#/p/HEFI/documents'); await page.waitForSelector('.lib-card');
    await expect('documents gate unblocked', async () => { const t = await page.locator('.gate').first().innerText(); if (/Resolve the/.test(t)) throw new Error('gate still blocked'); });
    // sprint settings: 3-day sprints, replan, compressed ceremonies
    await go(page, '#/p/HEFI/plan'); await page.waitForSelector('.sprint');
    await expect('replan with 3-day sprints', async () => { await page.click('.plan-settings-line button'); await page.click('.drawer .segmented button:has-text("3")'); await page.click('.drawer button:has-text("Save and replan")'); await page.waitForSelector('.plan-settings-line:has-text("3 working days")', { timeout: 6000 }); });
    await shot(page, '04-replanned', tag);
    await expect('ceremonies compress', async () => { await page.click('.tabs [role=tab]:has-text("Ceremonies")'); await page.waitForSelector('.doc-excerpt'); const t = await page.locator('.doc-tab').innerText(); if (!/compressed/.test(t) || !/Combined review and retrospective/.test(t)) throw new Error('no compressed ceremonies'); });
    await shot(page, '05-ceremonies-3-day', tag);
    await page.click('.tabs [role=tab]:has-text("Release")'); await page.waitForSelector('.timeline svg'); await shot(page, '06-release-3-day', tag);
    // RAID save
    await expect('save a RAID item', async () => { await page.click('.tabs [role=tab]:has-text("RAID")'); await page.click('.raid-tab button[aria-label="Edit RSK-02"]'); await page.fill('.raid-edit input', 'Delivery Manager'); await page.click('.raid-edit button:has-text("Save")'); await page.waitForSelector('.raid-tab td:has-text("Delivery Manager")', { timeout: 5000 }); });
    // evaluation run and proposal decision
    await go(page, '#/p/HEFI/governance'); await page.waitForSelector('.audit-what');
    await expect('run the evaluation set', async () => { await page.click('.tabs [role=tab]:has-text("Evaluation set")'); await page.click('button:has-text("Run the evaluation set")'); await page.waitForFunction(() => document.querySelectorAll('.run-chip').length === 3, null, { timeout: 6000 }); });
    await shot(page, '07-eval-run', tag);
    await expect('keep a human edit over a proposal', async () => { await page.click('.tabs [role=tab]:has-text("Regeneration proposals")'); await page.click('.gov-proposal button:has-text("Keep mine")'); await page.waitForSelector('.state:has-text("No proposals waiting")', { timeout: 5000 }); });
    await expect('audit shows the new actions', async () => { await page.click('.tabs [role=tab]:has-text("Audit log")'); await page.waitForSelector('.audit-what'); const t = await page.locator('.gov-screen table').innerText(); for (const w of ['Saved a document version', 'Replanned the sprints', 'Kept a human edit over new text']) if (!t.includes(w)) throw new Error(`missing "${w}"`); });
    await shot(page, '08-audit-after', tag);
    await ctx.close();
  }

  // ---------- Saltmarsh, default mock (no stage-7 flag): no Harborview content may leak ----------
  if (!only || only === 'scsf') {
    const tag = 'scsf';
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag}: console error: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${tag}: page error: ${e.message}`));
    await login(page);
    const leak = async (what) => { const t = await page.locator('.work-scroll').innerText(); if (/Harborview|Ledgerline|Enrollment Operations|RSK-0/.test(t)) problems.push(`${tag}: ${what} shows Harborview content`); };
    await go(page, '#/p/SCSF/documents'); await page.waitForSelector('.lib-card'); await leak('library'); await shot(page, '01-library', tag);
    for (const d of ['tech-spec', 'source-to-target', 'process-flows', 'raci', 'glossary', 'stakeholder-update', 'status-report', 'ceremonies', 'nfr', 'runbook']) {
      await go(page, `#/p/SCSF/documents?doc=${d}`); await page.waitForSelector('.paper .blocks'); await leak(d);
      if (d === 'tech-spec' || d === 'raci') await shot(page, `02-${d}`, tag);
    }
    await go(page, '#/p/SCSF/plan'); await page.waitForSelector('.sprint, .state'); await leak('plan'); await shot(page, '03-plan', tag);
    await page.click('.tabs [role=tab]:has-text("RAID")'); await page.waitForTimeout(400); await shot(page, '04-plan-raid-empty', tag);
    await go(page, '#/p/HEFI/documents'); await page.waitForSelector('.state'); await shot(page, '05-hefi-locked', tag);
    await go(page, '#/p/HEFI/governance'); await page.waitForSelector('.audit-what'); await shot(page, '06-hefi-governance-unlocked', tag);
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(`${count} screenshots in ${OUT}`);
if (problems.length) { console.log(`\n${problems.length} problems:\n` + [...new Set(problems)].join('\n')); process.exit(1); }
console.log('No console errors and no horizontal overflow.');
