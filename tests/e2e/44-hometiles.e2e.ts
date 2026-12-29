// Pinned tiles on Home: pin parts of Ask Forge answers, see them on Home as live tiles or a dated snapshot, reorder them
// by dragging and from the menu, rename, resize, remove and undo, and check that nobody else sees them. No model is called.
// Relies on the sample project loaded by 02-pipeline. FORGE_SHOTS=<folder> also saves screenshots.
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { AskAnswer, AskEvent, AskSuggestions } from '../../shared/ask.ts';
import type { HomeTiles } from '../../shared/hometiles.ts';
import { api, getJson, KEY, stateFile } from './helpers.ts';

const SHOTS = process.env.FORGE_SHOTS;
const TILES = `/api/projects/${KEY}/home/tiles`;
const ASK = `/api/projects/${KEY}/ask`;
const list = async (ctx: APIRequestContext) => (await getJson<HomeTiles>(ctx, TILES)).tiles;
async function clean(ctx: APIRequestContext) {
  await ctx.delete(`${ASK}/thread`);
  for (const t of await list(ctx)) await ctx.delete(`${TILES}/${t.id}`);
}
async function ask(ctx: APIRequestContext, question: string, suggestionId?: string): Promise<AskAnswer> {
  const r = await ctx.post(ASK, { data: { question, suggestionId } });
  const done = (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as AskEvent).find((e) => e.type === 'answer');
  expect(done, question).toBeTruthy();
  return (done as Extract<AskEvent, { type: 'answer' }>).answer;
}
const titles = (page: Page) => page.locator('.ht-tile h3').allInnerTexts();
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const option = async (tile: Locator, name: string) => { await tile.locator('.ht-more').click(); await tile.getByRole('menuitem', { name, exact: true }).click(); };

/** Tiles glide to a new place: wait until they are there before pointing at one. */
const settled = (page: Page) => expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.ht-tile')].flatMap((e) => e.getAnimations()).length)).toBe(0);

test.use({ storageState: stateFile('author'), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
test.describe.configure({ mode: 'serial' });

test('pin from the chat, arrange on Home, and keep it to yourself', async ({ page }) => {
  const ctx = await api('author'); const other = await api('reviewer');
  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
  try {
    await clean(ctx); await clean(other);
    // which ready-made questions draw what depends on the data, so look rather than naming them here
    const suggest = await getJson<AskSuggestions>(ctx, `${ASK}/suggestions`);
    const found = new Map<string, AskAnswer>();
    for (const s of suggest.groups.flatMap((g) => g.items)) {
      const a = await ask(ctx, s.question, s.id);
      for (const b of a.blocks) if (!found.has(b.type) && (b.type !== 'stats' || b.items.length > 1)) found.set(b.type, a);
      if (['stats', 'bars', 'ring', 'table', 'items'].every((t) => found.has(t))) break;
    }
    expect([...found.keys()]).toEqual(expect.arrayContaining(['stats', 'bars', 'items']));
    await ctx.delete(`${ASK}/thread`);
    const wanted = [...new Set(['ring', 'stats', 'bars', 'items', 'table'].map((t) => found.get(t)).filter((a) => !!a).map((a) => a!.question))];
    for (const q of wanted) await ask(ctx, q);

    await page.goto(`/#/p/${KEY}/home`);
    const empty = page.getByTestId('home-tiles-empty');
    await expect(empty).toContainText('Pin a chart or a number from any Ask Forge answer and it shows here.');
    await shot(page, 'home-empty');
    await empty.getByRole('button', { name: 'Open Ask Forge' }).click();
    const panel = page.getByTestId('ask-panel');
    const block = (type: string) => panel.locator(`.ask-block[data-block="${type}"]`).filter({ has: page.locator('.ht-pin') });

    // one press pins, and the tile is on Home at once, beside the open chat
    const bars = block('bars').first();
    await bars.scrollIntoViewIfNeeded(); await bars.hover();
    const pin = bars.locator('.ht-pin');
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await pin.click();
    await expect(page.locator('.toast').filter({ hasText: 'Pinned to Home' }).first()).toBeVisible();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    const tiles = page.locator('.ht-tile');
    await expect(tiles).toHaveCount(1);
    await expect(tiles.first()).toContainText('Live');
    // the bars are coloured although there is no chat panel around them
    expect(await tiles.first().locator('.ask-bar .tr i').first().evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');

    // a row of numbers offers the row or one of them; Esc closes the menu and not the chat
    const stats = block('stats').filter({ has: page.locator('[aria-haspopup=menu]') }).first();
    await stats.scrollIntoViewIfNeeded(); await stats.hover();
    await stats.locator('.ht-pin').click();
    await expect(stats.getByRole('menuitemcheckbox').first()).toBeFocused();
    await shot(page, 'pin-menu');
    await page.keyboard.press('Escape');
    await expect(stats.getByRole('menu')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(stats.locator('.ht-pin')).toBeFocused();
    await stats.locator('.ht-pin').click();
    await stats.getByRole('menuitemcheckbox').nth(1).click();
    await expect(tiles).toHaveCount(2);
    await stats.locator('.ht-pin').click();
    await stats.getByRole('menuitemcheckbox').first().click();
    await expect(tiles).toHaveCount(3);
    const items = block('items').first();
    await items.scrollIntoViewIfNeeded(); await items.hover();
    await items.locator('.ht-pin').click();
    await expect(tiles).toHaveCount(4);
    for (const t of ['ring', 'table']) {
      if (!(await block(t).count())) continue;
      const b = block(t).first(); const n = await tiles.count();
      await b.scrollIntoViewIfNeeded(); await b.hover(); await b.locator('.ht-pin').click();
      await expect(tiles).toHaveCount(n + 1);
    }

    // pressing again takes it off, and once more puts it back
    await pin.scrollIntoViewIfNeeded(); await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');

    // a typed answer is a dated snapshot
    const typed = await ask(ctx, 'show me everything about eligibility file rejection');
    expect(typed.mode).not.toBe('instant');
    const at = typed.blocks.findIndex((b) => ['bars', 'ring', 'items', 'table', 'stats'].includes(b.type));
    expect(at, 'the typed answer has something to pin').toBeGreaterThanOrEqual(0);
    expect((await ctx.post(TILES, { data: { answerId: typed.id, blockIndex: at } })).status()).toBe(201);

    await page.keyboard.press('Escape');
    await page.reload();
    if (await panel.isVisible()) await panel.getByRole('button', { name: /^Close/ }).first().click();
    const snap = tiles.filter({ hasText: 'Typed answers do not update.' });
    await expect(snap).toHaveCount(1);
    await expect(snap).toContainText('Snapshot from');
    const n = await tiles.count();

    // the menu moves a tile, says so, and keeps the focus on it
    const before = await titles(page);
    await option(tiles.nth(0), 'Move later');
    await expect.poll(() => titles(page)).toEqual([before[1], before[0], ...before.slice(2)]);
    await expect(page.getByTestId('home-tiles-live')).toContainText(`moved to place 2 of ${n}`);
    await expect(tiles.nth(1).locator('.ht-more')).toBeFocused();
    await expect.poll(async () => (await list(ctx)).map((t) => t.id)).toEqual(await tiles.evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.tile)));

    // dragging: the last tile to the first place, saved at once
    const from = tiles.nth(1); const id = await from.getAttribute('data-tile');
    await page.evaluate(() => document.querySelector('.work-scroll')?.scrollTo(0, 0));
    await settled(page);
    const g = (await from.locator('.ht-grip').boundingBox())!; const to = (await tiles.nth(0).boundingBox())!;
    await page.mouse.move(g.x + 10, g.y + 10); await page.mouse.down();
    await page.mouse.move(to.x + 80, to.y + 60, { steps: 12 });
    await expect(page.locator('.ht-tile.held')).toHaveAttribute('data-tile', id!);
    await shot(page, 'home-dragging');
    await page.mouse.up();
    await expect(tiles.nth(0)).toHaveAttribute('data-tile', id!);
    await expect.poll(async () => (await list(ctx))[0].id).toBe(id);

    // Esc puts a held tile back
    await settled(page);
    const h = (await tiles.nth(0).locator('.ht-grip').boundingBox())!; const over = (await tiles.nth(1).boundingBox())!;
    await page.mouse.move(h.x + 10, h.y + 10); await page.mouse.down(); await page.mouse.move(over.x + 60, over.y + 60, { steps: 8 });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await expect(tiles.nth(0)).toHaveAttribute('data-tile', id!);

    // an order that cannot be saved goes back, with a message
    await page.route('**/home/tiles/order', (r) => r.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Nothing was saved.' } } }));
    await option(tiles.nth(0), 'Move later');
    await expect(page.locator('.toast.red')).toContainText('The new order was not saved');
    await expect(tiles.nth(0)).toHaveAttribute('data-tile', id!);
    await page.unroute('**/home/tiles/order');

    // rename, size, remove and undo
    await option(tiles.nth(0), 'Rename');
    await page.getByLabel('Name', { exact: true }).fill('My own name');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(tiles.nth(0).locator('h3')).toContainText('My own name');
    const wide = /wide/.test((await tiles.nth(0).getAttribute('class'))!);
    await option(tiles.nth(0), wide ? 'Make small' : 'Make wide');
    await expect(tiles.nth(0)).toHaveClass(wide ? /small/ : /wide/);
    await option(tiles.nth(0), wide ? 'Make wide' : 'Make small');
    await option(tiles.nth(0), 'Remove');
    await expect(tiles).toHaveCount(n - 1);
    await page.locator('.toast').filter({ hasText: 'My own name' }).getByRole('button', { name: 'Undo' }).click();
    await expect(tiles.nth(0).locator('h3')).toContainText('My own name');
    await expect.poll(async () => { const t = await list(ctx); return [t.length, t[0].title]; }).toEqual([n, 'My own name']);

    for (const d of await page.locator('.toast').getByRole('button', { name: 'Dismiss' }).all()) await d.click().catch(() => undefined);
    await page.mouse.move(5, 500);
    await shot(page, 'home-tiles');
    if (SHOTS) {
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; }); await shot(page, 'home-tiles-light');
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.evaluate(() => { localStorage.setItem('forge.sourceFolded', 'true'); localStorage.setItem('forge.railCollapsed', 'true'); });
      await page.setViewportSize({ width: 1440, height: 1900 }); await page.reload(); await expect(tiles).toHaveCount(n); await shot(page, 'home-tiles-full');
      await page.setViewportSize({ width: 390, height: 844 }); await page.reload(); await expect(tiles).toHaveCount(n); await tiles.first().scrollIntoViewIfNeeded(); await shot(page, 'home-tiles-phone');
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    // what a tile shows still opens the item behind it
    const item = page.locator('.ht-body .ask-items button').first(); const code = (await item.locator('.ask-chip-id').innerText()).trim();
    await item.click();
    await expect(page).not.toHaveURL(/\/home$/);
    await expect(page.locator('.lineage')).toContainText(code);

    // nobody else sees or can touch any of it
    expect(await list(other)).toEqual([]);
    expect((await other.delete(`${TILES}/${id}`)).status()).toBe(404);
    expect(await list(ctx)).toHaveLength(n);
    expect(errors).toEqual([]);
  } finally {
    await clean(ctx); await ctx.dispose(); await other.dispose();
  }
});
