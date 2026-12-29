// Presenter mode: panels fold for the presentation only, the text grows in three steps, account and network details
// are covered (also straight after a reload), a ring follows the pointer, and leaving puts everything back.
// Relies on the sample project loaded and approved by 02-pipeline, as the other late specs do.
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { E2E, KEY, api, getJson, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin'), deviceScaleFactor: 2 });

const NAME = 'Dana Whitfield';
const shot = (page: Page, name: string) => page.screenshot({ path: join(E2E.root, 'docs', 'presenter', name) });
const pill = (page: Page) => page.getByRole('group', { name: 'Presenter mode' });
const saved = (page: Page) => page.evaluate(() => [localStorage.getItem('forge.railCollapsed'), localStorage.getItem('forge.sourceFolded')]);
/** What presenter mode has painted over on the page. */
const covered = (page: Page) => page.evaluate(() => [...((CSS as any).highlights.get('present-private') ?? [])].map(String));
const press = async (page: Page, key: string) => { await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.keyboard.press(key); };
const topBarFits = (page: Page) => page.evaluate(() => {
  const bar = document.querySelector('.topbar')!;
  const boxes = [...bar.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
  const overlap = boxes.some((r, i) => i > 0 && r.left < boxes[i - 1].right - 1);
  const titleCut = (() => { const b = bar.querySelector('.stage-title b')!; return b.scrollWidth > b.clientWidth + 1; })();
  return { over: bar.scrollWidth - bar.clientWidth, last: Math.round(boxes[boxes.length - 1].right) <= innerWidth, overlap, titleCut, page: document.documentElement.scrollWidth <= innerWidth };
});
const FITS = { over: 0, last: true, overlap: false, titleCut: false, page: true };

// the admin gets a real-looking name for these tests, and its own back afterwards
let own = 'Admin';
async function rename(displayName: string) {
  const ctx = await api('admin');
  const me = (await getJson<{ id: string; username: string; displayName: string }[]>(ctx, '/api/users')).find((u) => u.username === 'admin')!;
  const r = await ctx.patch(`/api/users/${me.id}`, { data: { displayName } });
  expect(r.ok(), await r.text()).toBeTruthy();
  await ctx.dispose();
  return me.displayName;
}
test.beforeAll(async () => { const was = await rename(NAME); if (was !== NAME) own = was; });
test.afterAll(async () => { await rename(own); });

test('P folds the panels for the presentation only, and leaving puts them back', async ({ page }) => {
  await openScreen(page, 'quality');
  const app = page.locator('.app');
  await expect(app).not.toHaveClass(/rail-collapsed|source-folded/);
  await press(page, '['); await press(page, '[');
  await press(page, ']'); await press(page, ']');
  const before = await saved(page);
  const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(await size()).toBe(16);
  await press(page, 'p');
  await expect(app).toHaveClass(/rail-collapsed/); await expect(app).toHaveClass(/source-folded/);
  await expect(page.getByTestId('present-status')).toContainText('Presenter mode is on');
  expect(await size()).toBe(20);
  // [ and the panels' own buttons change the presentation, not the saved choice
  await press(page, '['); await expect(app).not.toHaveClass(/rail-collapsed/);
  await page.getByRole('button', { name: 'Collapse the stage list' }).click(); await expect(app).toHaveClass(/rail-collapsed/);
  await page.getByRole('button', { name: /Open the source panel/ }).click(); await expect(app).not.toHaveClass(/source-folded/);
  await page.getByRole('button', { name: /Fold the source panel/ }).click(); await expect(app).toHaveClass(/source-folded/);
  // so does the command palette
  await page.keyboard.press('Control+k'); await page.keyboard.type('source panel'); await page.keyboard.press('Enter');
  await expect(app).not.toHaveClass(/source-folded/);
  expect(await saved(page)).toEqual(before);
  await press(page, ']');
  // Automation folds the panel itself and opens it again on the way out: that must not open it in front of an audience
  await openScreen(page, 'automation'); await openScreen(page, 'quality');
  await expect(app).toHaveClass(/source-folded/);
  await pill(page).hover();
  await pill(page).getByRole('button', { name: 'Leave' }).click();
  await expect(app).not.toHaveClass(/rail-collapsed|source-folded/);
  expect(await saved(page)).toEqual(before);
  expect(await size()).toBe(16);
  await expect(page.getByTestId('present-status')).toContainText('Presenter mode is off');
  await expect(page.locator('.user-btn')).toHaveAccessibleName(new RegExp(NAME));
});

test('the text size has three steps, is remembered, and the top bar holds at each', async ({ page }) => {
  await openScreen(page, 'intake');
  await openScreen(page, 'quality'); // so the Back button is there too
  await press(page, 'p');
  const bad: unknown[] = [];
  await pill(page).getByRole('button', { name: 'Smaller text' }).click();
  for (const pct of [112, 125, 140]) {
    await expect(pill(page)).toContainText(`${pct}%`);
    for (const [width, height] of [[1440, 900], [1280, 720]]) {
      await page.setViewportSize({ width, height });
      for (const to of [`/#/p/${KEY}/quality`, `/#/p/${KEY}/traceability`, '/#/projects', '/#/settings/users']) {
        await page.goto(to); await expect(page.locator('main h1').first()).toBeVisible(); await page.waitForTimeout(350);
        const fit = await topBarFits(page);
        if (JSON.stringify(fit) !== JSON.stringify(FITS)) bad.push({ pct, width, to, ...fit });
        // the pill stays clear of the bars under the page and of the Ask Forge pill
        const clash = await page.evaluate(() => { const p = document.querySelector('.present-pill')!.getBoundingClientRect(); return [...document.querySelectorAll('.gate, .ask-pill, .rail')].some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top; }); });
        if (clash) bad.push({ pct, width, to, clash });
      }
    }
    await pill(page).hover();
    if (pct < 140) await pill(page).getByRole('button', { name: 'Larger text' }).click();
  }
  expect(bad).toEqual([]);
  await expect(pill(page).getByRole('button', { name: 'Larger text' })).toBeDisabled();
  await page.reload();
  await expect(pill(page)).toContainText('140%');
});

test('account and network details are covered, and stay covered through a reload', async ({ page }) => {
  // notes any moment at which the name could be read while the page should be masked
  await page.addInitScript((name) => {
    (window as any).leaks = 0;
    if (sessionStorage.getItem('forge.presenting') !== '1') return;
    const look = () => { const b = document.querySelector('.user-btn'); if (b && (document.documentElement.dataset.presenting !== '1' || (b.getAttribute('aria-label') ?? '').includes(name) || getComputedStyle(b.querySelector('.avatar')!).visibility !== 'hidden')) (window as any).leaks++; requestAnimationFrame(look); };
    requestAnimationFrame(look);
  }, NAME);
  await openScreen(page, 'quality');
  await press(page, 'p');
  await page.reload();
  const user = page.locator('.user-btn');
  await expect(user).toHaveAccessibleName('Presenter. Account menu');
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => (window as any).leaks)).toBe(0);
  await user.click();
  await expect(page.getByText(NAME, { exact: true })).toBeHidden();
  expect(await page.locator('.user-btn, .topbar .menu-head').allInnerTexts().then((t) => t.join(' '))).not.toMatch(/Dana|admin/i);
  await page.keyboard.press('Escape');
  await expect(page.locator('.model-link')).not.toHaveAttribute('title', /Replay|model answers/);

  const main = page.locator('main');
  await page.goto('/#/settings/users');
  await expect(main.getByRole('heading', { name: 'What each role can do' })).toBeVisible();
  await expect(main.locator('table')).toBeHidden();
  await expect(main.getByRole('button', { name: 'Add user' })).toBeHidden();
  await shot(page, 'settings-users-covered.png');
  await page.goto('/#/settings/jira');
  await expect(main.getByRole('heading', { name: 'Site and account' })).toBeVisible();
  await expect(page.locator('#jira-email')).toHaveCount(1); await expect(page.locator('#jira-email')).toBeHidden(); await expect(page.locator('#jira-site')).toBeHidden();
  await page.goto('/#/settings/about');
  await expect(main.getByText('Notice', { exact: true })).toBeVisible();
  await expect(main.locator('.qr').first()).toBeHidden(); await expect(main.locator('.network-card')).toHaveCount(1);
  await expect(page.locator('.topbar .notice')).toBeVisible();

  // words elsewhere: the Jira account, the address of this computer, and the name in the audit log
  await openScreen(page, 'jira');
  await page.getByRole('tab', { name: 'Push to Jira' }).click();
  await page.getByRole('button', { name: 'Test the connection' }).click();
  await expect(page.locator('.conn')).toContainText('Connected to');
  await expect.poll(() => covered(page)).toContain(`127.0.0.1:${E2E.jiraPort}`);
  await expect(page.locator('.conn dt', { hasText: 'Signed in as' }).locator('+ dd')).toHaveCSS('visibility', 'hidden');
  await shot(page, 'jira-words-covered.png');
  const ctx = await api('admin');
  const lan = (await getJson<{ lan: string[] }>(ctx, '/api/system')).lan[0];
  await ctx.dispose();
  await openScreen(page, 'automation');
  await expect(page.getByText('FORGE_URL').first()).toHaveCount(1);
  if (lan) await expect.poll(() => covered(page)).toContain(lan.replace(/\/$/, ''));
  await openScreen(page, 'governance');
  await expect(main.locator('td', { hasText: NAME }).first()).toBeVisible();
  expect(await covered(page)).toContain(NAME);
  // the upload token, on the one visit that shows it, and the folder it is delivered to
  await openScreen(page, 'progress');
  await page.locator('.page-head').getByRole('button', { name: 'Record results' }).click();
  await page.getByRole('button', { name: /^(Issue upload|Rotate) token$/ }).click();
  const token = await main.locator('dd', { hasText: 'x-forge-token' }).innerText();
  await expect.poll(async () => (await covered(page)).filter((t) => t.length >= 24 && token.includes(t)).length).toBeGreaterThan(0);

  await press(page, 'p');
  await page.goto('/#/settings/users');
  await expect(main.locator('table')).toBeVisible();
  expect(await page.evaluate(() => (CSS as any).highlights.has('present-private'))).toBe(false);
});

test('a ring follows the pointer above everything, but not for touch, and the pill goes quiet', async ({ page }) => {
  await openScreen(page, 'quality');
  await page.keyboard.press('Control+k'); await page.keyboard.type('presenter'); await page.keyboard.press('Enter');
  await expect(pill(page)).toBeVisible();
  const ring = page.locator('.present-ring span');
  await page.mouse.move(700, 400);
  await expect(ring).toBeVisible();
  const box = (await ring.boundingBox())!;
  expect(Math.round(box.x + box.width / 2)).toBe(700); expect(Math.round(box.y + box.height / 2)).toBe(400);
  const top = await page.evaluate(() => { const z = (e: Element) => Number(getComputedStyle(e).zIndex) || 0; const r = document.querySelector('.present-ring')!; return { events: getComputedStyle(r).pointerEvents, above: [...document.querySelectorAll('body *')].every((e) => e === r || z(e) < z(r)) }; });
  expect(top).toEqual({ events: 'none', above: true });
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', clientX: 50, clientY: 50 })));
  await expect(ring).toBeHidden();
  await expect(page.locator('.present-pill')).toHaveClass(/quiet/, { timeout: 8000 });
  await expect(page.locator('.present-pill')).toHaveCSS('opacity', '0.5');
  await page.locator('.present-pill').hover();
  await expect(page.locator('.present-pill')).toHaveCSS('opacity', '1');
  await page.mouse.move(760, 330); await page.waitForTimeout(400);
  await shot(page, 'project-dark.png');
  await page.getByRole('button', { name: /Switch to the light theme/ }).click();
  await page.locator('.present-pill').getByRole('button', { name: 'Leave' }).focus();
  await page.mouse.move(760, 330); await page.waitForTimeout(400);
  await shot(page, 'project-light.png');
});

test('signing out ends the presentation', async ({ page }) => {
  // a session of its own, so the saved one is not signed out
  await page.context().clearCookies();
  const r = await page.request.post('/api/auth/login', { data: { username: 'viewer', password: E2E.password } });
  expect(r.ok()).toBeTruthy();
  await page.goto('/#/projects');
  await expect(page.locator('main h1').first()).toBeVisible();
  await press(page, 'p');
  await expect(page.locator('html')).toHaveAttribute('data-presenting', '1');
  await page.locator('.user-btn').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/#\/login/);
  await expect(page.locator('html')).not.toHaveAttribute('data-presenting', '1');
});
