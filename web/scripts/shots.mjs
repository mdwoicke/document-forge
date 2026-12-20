// Screenshot tour of the web screens against the dev mock.
//   cd web && npx vite --port 4870 --mode mock   (or: VITE_MOCK=1 npx vite --port 4870)
//   node scripts/shots.mjs                       -> web/shots/*.png and a summary
// Uses @playwright/test from the repo root. Fails (exit 1) on console errors or horizontal overflow.
import { chromium } from '@playwright/test';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://localhost:4870';
const OUT = fileURLToPath(new URL('../shots/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const only = process.argv[2]; // optional filter on shot name
const problems = [];

const sizes = [{ w: 1440, h: 900 }, { w: 1024, h: 700 }];
const themes = ['light', 'dark'];

async function newPage(browser, theme, size, storage = {}) {
  const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${theme} ${size.w}: console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${theme} ${size.w}: page error: ${e.message}`));
  return { ctx, page };
}
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(450); };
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
  await page.screenshot({ path: `${OUT}${tag}-${name}.png` });
}
async function login(page, user = 'admin') {
  await page.goto(`${BASE}/#/login`);
  await page.waitForSelector('#u');
  await page.fill('#u', user); await page.fill('#pw', 'forge-demo-pass');
  await page.click('button[type=submit]');
  await page.waitForSelector('.project-list, .state', { timeout: 10000 });
}

// Use Playwright's own browser; if that exact build is not installed, fall back to the newest
// headless shell already on this machine rather than downloading one.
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
    await page.goto(`${BASE}/#/login`); await page.waitForSelector('#u'); await shot(page, '01-login', tag);
    // error state on the login form
    await page.fill('#u', 'admin'); await page.fill('#pw', 'wrong'); await page.click('button[type=submit]'); await page.waitForSelector('.callout.red');
    await shot(page, '01b-login-error', tag);
    await login(page);
    await shot(page, '02-projects', tag);

    await go(page, '#/p/HEFI/intake'); await page.waitForSelector('.doc-card'); await page.waitForTimeout(300); await shot(page, '03-intake', tag);
    await go(page, '#/p/HEFI/understand'); await page.waitForSelector('table.table tbody tr[data-trace-id]'); await shot(page, '04-understand', tag);
    await page.click('tr[data-trace-id="REQ-014"] td:nth-child(3)'); await page.waitForSelector('.lineage .chip'); await page.waitForTimeout(400);
    await shot(page, '05-understand-trace', tag);
    await page.click('tr[data-trace-id="REQ-024"] td:nth-child(3)'); await page.waitForTimeout(500);
    await shot(page, '05b-trace-assumption', tag);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k'); await page.waitForSelector('.palette'); await page.keyboard.type('REQ-01'); await page.waitForTimeout(500);
    await shot(page, '06-palette', tag);
    await page.keyboard.press('Escape');
    await page.keyboard.press('?'); await page.waitForSelector('.keys'); await shot(page, '07-help', tag); await page.keyboard.press('Escape');

    await go(page, '#/p/HEFI/quality'); await page.waitForSelector('.role-group'); await shot(page, '08-quality-questions', tag);
    await page.click('#q-tab-overview'); await page.waitForSelector('.histo'); await shot(page, '09-quality-overview', tag);
    await page.click('#q-tab-scores'); await page.waitForSelector('.rewrite'); await shot(page, '10-quality-scores', tag);
    await page.click('#q-tab-pairs'); await page.waitForSelector('.pair'); await shot(page, '11-quality-pairs', tag);
    await go(page, '#/p/HEFI/design'); await page.waitForSelector('.state'); await shot(page, '12-locked', tag);

    await go(page, '#/p/SCSF/understand'); await page.waitForSelector('tr[data-trace-id="REQ-006"]');
    await page.click('tr[data-trace-id="REQ-006"] td:nth-child(3)'); await page.waitForSelector('.lineage .chip'); await page.waitForTimeout(450);
    await shot(page, '13-full-lineage', tag);

    await go(page, '#/settings/provider'); await page.waitForSelector('.provider'); await shot(page, '15-settings-provider', tag);
    await go(page, '#/settings/users'); await page.waitForSelector('table.table'); await shot(page, '16-settings-users', tag);
    await go(page, '#/settings/jira'); await page.waitForSelector('#jira-site'); await shot(page, '16b-settings-jira', tag);
    await go(page, '#/settings/about'); await page.waitForSelector('.network-card'); await shot(page, '17-settings-about', tag);
    await ctx.close();
  }

  // role and state variants, light 1440 only
  {
    const { ctx, page } = await newPage(browser, 'light', sizes[0]);
    await login(page, 'viewer');
    await go(page, '#/p/HEFI/quality'); await page.waitForSelector('.gate'); await shot(page, '18-viewer-quality', 'light-1440');
    await ctx.close();
  }
  {
    const { ctx, page } = await newPage(browser, 'light', sizes[1], { 'forge.mock.down': '1' });
    await login(page, 'author');
    await go(page, '#/p/HEFI/understand'); await page.waitForSelector('table.table');
    await page.getByRole('button', { name: /Re-run/ }).click(); await page.waitForSelector('.state.model');
    await shot(page, '19-model-unavailable', 'light-1024');
    await ctx.close();
  }
  {
    const { ctx, page } = await newPage(browser, 'dark', sizes[0], { 'forge.mock.empty': '1' });
    await login(page, 'admin');
    await shot(page, '20-projects-empty', 'dark-1440');
    await ctx.close();
  }
  {
    const { ctx, page } = await newPage(browser, 'light', sizes[0]);
    await login(page, 'author');
    await go(page, '#/p/HEFI/understand'); await page.waitForSelector('table.table');
    await page.getByRole('button', { name: /Re-run/ }).click(); await page.waitForSelector('.run-card'); await page.waitForTimeout(1200);
    await shot(page, '21-running', 'light-1440');
    await page.waitForTimeout(3600);
    await go(page, '#/p/HEFI/quality'); await page.waitForSelector('.role-group');
    await page.getByRole('button', { name: 'Send back' }).click(); await page.waitForSelector('[role=dialog]'); await shot(page, '21b-send-back', 'light-1440'); await page.keyboard.press('Escape');
    await page.locator('.question.open textarea').first().fill('Groups 104 and 221 are expedited; their acknowledgement is due within 4 hours.');
    await page.getByRole('button', { name: 'Save answer' }).first().click(); await page.waitForTimeout(500);
    await shot(page, '22-question-answered', 'light-1440');
    await go(page, '#/p/HEFI/intake'); await page.waitForSelector('.doc-card'); await page.keyboard.press(']'); await page.keyboard.press('['); await page.waitForTimeout(400);
    await shot(page, '23-folded-panels', 'light-1440');
    await ctx.close();
  }
} finally {
  await browser.close();
}

if (problems.length) { console.log(`Problems (${problems.length}):\n- ${[...new Set(problems)].join('\n- ')}`); process.exitCode = 1; }
else console.log(`All shots saved to ${OUT} with no console errors and no horizontal overflow.`);
