// Project rewind (#/p/HEFI/rewind) on the sample that 02-pipeline took through every stage: the replay agrees with the
// stages table, the keyboard and the pointer move the thumb, the address holds the moment and Back returns to it, the
// play-through runs from Intake to now, an item opens then and now, and a viewer can use all of it without a write.
import { test, expect, type Page } from '@playwright/test';
import { KEY, api, getJson, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('viewer') });
const thumb = (page: Page) => page.getByRole('slider', { name: 'Moment in the project' });
interface Moment { at: string; kind: string; title: string; total: number }
const timeline = async () => (await getJson<{ moments: Moment[] }>(await api('viewer'), `/api/projects/${KEY}/rewind/timeline`)).moments;
const SHOTS = process.env.FORGE_REWIND_SHOTS;

test('the replay ends where the project stands, and every stop counts the same as the state', async () => {
  const ctx = await api('viewer'); const ms = await timeline(); const base = `/api/projects/${KEY}`;
  const table = await getJson<{ stage: string; state: string }[]>(ctx, `${base}/stages`);
  // just before Now, so that this is the replay itself and not a copy of the table
  const last = await getJson(ctx, `${base}/rewind/state?at=${new Date(Date.now() - 1).toISOString()}`);
  expect(last.stages.map((s: { stage: string; state: string }) => [s.stage, s.state])).toEqual(table.map((s) => [s.stage, s.state]));
  for (const m of ms) expect((await getJson(ctx, `${base}/rewind/state?at=${m.at}`)).itemsThen, m.title).toBe(m.total);
});

test('keys, pointer, address and Back', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/rewind')) writes.push(r.url()); });
  await openScreen(page, 'rewind');
  const ms = await timeline(); const n = ms.length;
  await expect(thumb(page)).toHaveAttribute('aria-valuetext', `Now. Stop ${n} of ${n}.`);
  await expect(page.getByTestId('rw-ribbon')).toHaveCount(0);

  await thumb(page).focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('rw-title')).toHaveText('The sample project was created');
  await expect(page.getByTestId('rw-ribbon')).toContainText('You are looking at the past. Nothing here can be changed.');
  await expect(page.getByTestId('rw-headline')).toContainText('No stage was approved yet');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('rw-title')).toContainText('8 source documents were uploaded');
  await expect(page.getByTestId('rw-docs').getByRole('listitem')).toHaveCount(8);
  await expect(thumb(page)).toBeFocused();

  // the pointer: click the design approval, then drag two stops to the left
  const k = ms.findIndex((m) => m.title.startsWith('Design approved'));
  const box = (await page.getByTestId('rw-strip').boundingBox())!; const x = (i: number) => box.x + (i / (n - 1)) * box.width; const y = box.y + box.height - 45;
  await page.mouse.move(x(k), y);
  await expect(page.getByTestId('rw-tip')).toContainText(ms[k].title);
  await page.waitForTimeout(1600); // a new gesture, not the end of the key presses
  await page.mouse.down(); await page.mouse.up();
  await expect(page.getByTestId('rw-title')).toContainText(ms[k].title);
  expect(decodeURIComponent(page.url())).toContain(`at=${ms[k].at}`);
  await expect(page.locator('[data-testid=rw-stages] li').nth(3)).toHaveAttribute('data-state', 'approved');
  await expect(page.locator('[data-testid=rw-stages] li').nth(5)).toHaveAttribute('data-state', 'locked');
  await page.mouse.down(); await page.mouse.move(x(k - 1), y, { steps: 4 }); await page.mouse.move(x(k - 2), y, { steps: 4 }); await page.mouse.up();
  await expect(page.getByTestId('rw-title')).toContainText(ms[k - 2].title);
  await page.goBack(); // the whole drag is one step back
  await expect(page.getByTestId('rw-title')).toContainText(ms[k].title);

  // the address alone brings the same moment
  await page.reload();
  await expect(page.getByTestId('rw-title')).toContainText(ms[k].title);
  await page.getByRole('button', { name: 'Back to now' }).click();
  await expect(page.getByTestId('rw-ribbon')).toHaveCount(0);
  expect(page.url()).not.toContain('at=');
  expect(writes).toEqual([]);
});

test('play runs from the first moment to now', async ({ page }) => {
  await openScreen(page, 'rewind');
  await page.getByRole('radio', { name: '4x' }).click();
  await page.getByRole('button', { name: 'Play from the start' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.getByTestId('rw-ribbon')).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  const held = await thumb(page).getAttribute('aria-valuenow');
  await page.waitForTimeout(700);
  expect(await thumb(page).getAttribute('aria-valuenow')).toBe(held);
  // an address opened while it plays ends the play-through and is the moment shown
  await page.getByRole('button', { name: 'Play to now' }).click();
  const m = (await timeline()).find((x) => x.title.startsWith('Understand approved'))!;
  await page.goto(`/#/p/${KEY}/rewind?at=${m.at}`);
  await expect(page.getByRole('button', { name: 'Play to now' })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.getByTestId('rw-title')).toContainText('Understand approved');
  await page.getByRole('button', { name: 'Play to now' }).click();
  await expect(page.getByRole('button', { name: 'Play from the start' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('rw-headline')).toContainText('the project holds');
});

test('with reduced motion it still steps, and nothing animates', async ({ browser }) => {
  const context = await browser.newContext({ storageState: stateFile('viewer'), reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage(); await openScreen(page, 'rewind');
  await page.getByRole('radio', { name: '4x' }).click();
  await page.getByRole('button', { name: 'Play from the start' }).click();
  await expect.poll(async () => Number(await thumb(page).getAttribute('aria-valuenow'))).toBeGreaterThan(3);
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect | null)?.target?.closest('.rw')).length)).toBe(0);
  await context.close();
});

test('items: filter, only what changed, then and now', async ({ page }) => {
  const m = (await timeline()).find((x) => x.title.startsWith('Understand finished'))!;
  await page.goto(`/#/p/${KEY}/rewind?at=${m.at}`);
  await expect(page.getByTestId('rw-rows').getByRole('button').first()).toContainText('REQ-');
  await page.getByLabel('Only what changed since').check();
  await expect(page.getByTestId('rw-rows').getByText(/^Changed: |^Removed since/).first()).toBeVisible();
  await page.getByTestId('rw-rows').getByRole('button').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('rw-changed-field').first()).toBeVisible();
  await expect(dialog).toContainText('Shown here');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByPlaceholder('Search by number or title').fill('no such words anywhere');
  await expect(page.getByText('Nothing here at that moment')).toBeVisible();
});

test('pictures for docs/rewind', async ({ browser }) => {
  test.skip(!SHOTS, 'set FORGE_REWIND_SHOTS to a folder to take them');
  const ms = await timeline(); const m = ms.find((x) => x.title.startsWith('Backlog finished'))!;
  for (const theme of ['dark', 'light'] as const) {
    const context = await browser.newContext({ storageState: stateFile('viewer'), deviceScaleFactor: 2, viewport: { width: 1440, height: 1180 } });
    const page = await context.newPage(); await openScreen(page, 'rewind');
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.goto(`/#/p/${KEY}/rewind?at=${m.at}`);
    await expect(page.getByTestId('rw-title')).toContainText('Backlog finished'); await page.waitForTimeout(900);
    await page.screenshot({ path: `${SHOTS}/rewind-${theme}.png` });
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Play to now' }).click(); await page.waitForTimeout(2300);
      await page.screenshot({ path: `${SHOTS}/rewind-playing.png` });
      await page.goto(`/#/p/${KEY}/rewind?at=${ms.find((x) => x.title.startsWith('Understand finished'))!.at}`);
      await page.getByTestId('rw-moment').scrollIntoViewIfNeeded(); await page.waitForTimeout(700);
      await page.getByTestId('rw-counts').evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/rewind-details.png` });
      await page.getByTestId('rw-rows').getByRole('button').first().click(); await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/rewind-then-and-now.png` });
    }
    await context.close();
  }
});
