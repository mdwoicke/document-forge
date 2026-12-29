// The scope trading desk on the sample project: the dial and the server agree, a free card moves it, a held card says
// why and moves with what depends on it, Suggest lays a trade out, and a trade is recorded, agreed, applied and undone.
// Which cards are free or held is read from the desk itself, so the sample can change without breaking this.
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { closure, holdsOn, indexDesk, oddsModel, percentWords, positionOf, sprintsBy, type Desk, type DeskIndex, type Trade } from '../../shared/tradedesk.ts';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

const SHOTS = process.env.FORGE_TRADEDESK_SHOTS;
const none = new Set<string>();
const url = `/api/projects/${KEY}/tradedesk`;
const load = async () => { const c = await api('viewer'); const d = await getJson<Desk>(c, url); await c.dispose(); return d; };
const oddsFor = (d: Desk) => oddsModel(d.calendar, d.basis, sprintsBy(d.calendar, d.dates.find((x) => x.key === d.openOn)!.date));
const dial = (page: Page) => page.getByTestId('td-dial');
const odds = async (page: Page) => Number(await dial(page).getAttribute('data-odds'));
const counted = (page: Page, what: string) => page.getByTestId('td-counts').locator(`[data-count="${what}"]`);
const card = (page: Page, id: string) => page.locator(`.td [data-card="${id}"]`);
const free = (ix: DeskIndex) => ix.desk.cards.filter((c) => c.side === 'before' && c.priority !== 'must' && !holdsOn(ix, none, [c.id]).length)
  .map((c) => ({ c, p: positionOf(ix, new Set([c.id])) })).sort((a, b) => b.p.counts.points - a.p.counts.points)[0];
const held = (ix: DeskIndex) => ix.desk.cards.filter((c) => c.side === 'before' && holdsOn(ix, none, [c.id]).length)
  .map((c) => ({ c, all: closure(ix, none, [c.id]) })).sort((a, b) => a.all.size - b.all.size)[0];
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(750); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };

/** Pick a card up and carry it over the line; `drop` lets go. */
async function carry(page: Page, id: string, drop = true) {
  await card(page, id).scrollIntoViewIfNeeded();
  await page.getByTestId('td-board').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  const from = (await card(page, id).boundingBox())!; const to = (await page.getByTestId('td-after').boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 70, from.y + from.height / 2 + 5, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  if (drop) await page.mouse.up();
}

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1440, height: 1000 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });

test.describe('as an author', () => {
  test.use({ storageState: stateFile('author') });

  test('the dial starts at the odds the server\'s plan gives, and says it is an estimate', async ({ page }) => {
    const d = await load(); const start = oddsFor(d).of(indexDesk(d).points);
    await openScreen(page, 'tradedesk');
    expect(await odds(page)).toBe(start);
    await expect(page.getByTestId('td-odds')).toHaveText(percentWords(start));
    await expect(page.getByTestId('td-basis')).toHaveText('Estimate: no finished sprints are recorded yet, so the spread is assumed.');
    await expect(page.locator('.td [data-card]')).toHaveCount(d.cards.length);
    await expect(card(page, d.cards[0].id)).toHaveAttribute('data-trace-id', d.cards[0].id);
    await shot(page, '01-desk');
  });

  test('dragging a free card moves the dial while it is still in the air, and the counters with it', async ({ page }) => {
    const ix = indexDesk(await load()); const { c, p } = free(ix);
    await openScreen(page, 'tradedesk');
    const start = await odds(page);
    await carry(page, c.id, false);
    await expect.poll(() => odds(page)).toBeGreaterThan(start);
    await expect(dial(page)).toBeInViewport({ ratio: 0.95 }); // the dial is what the drag is for
    await shot(page, '02-drag');
    await page.mouse.up();
    await expect(card(page, c.id)).toHaveAttribute('data-side', 'after');
    expect(await odds(page)).toBe(oddsFor(ix.desk).of(p.left));
    await expect(counted(page, 'story')).toHaveText(String(p.counts.stories));
    await expect(counted(page, 'point')).toHaveText(String(p.counts.points));
    await expect(counted(page, 'test')).toHaveText(String(p.counts.tests));
    await expect(page.getByTestId('td-plan')).toContainText('the planner puts go-live on');
    // back again, with the keyboard
    await card(page, c.id).focus(); await page.keyboard.press('m');
    await expect(card(page, c.id)).toHaveAttribute('data-side', 'before');
    expect(await odds(page)).toBe(start);
    expect((await load()).trades).toEqual([]);
  });

  test('a card others depend on resists, says why, and moves with them when asked', async ({ page }) => {
    const ix = indexDesk(await load()); const { c, all } = held(ix); const why = holdsOn(ix, none, [c.id])[0];
    await openScreen(page, 'tradedesk');
    const start = await odds(page);
    await carry(page, c.id);
    const ask = page.getByTestId('td-ask');
    await expect(ask).toHaveAttribute('data-kind', 'held');
    await expect(ask).toContainText(why.sentence);
    await expect(card(page, c.id)).toHaveAttribute('data-side', 'before');
    expect(await odds(page)).toBe(start);
    await shot(page, '03-held');
    await page.keyboard.press('Escape');
    await expect(ask).toBeHidden();
    await carry(page, c.id);
    await ask.getByRole('button', { name: /^Move it together with/ }).click();
    for (const id of all) await expect(card(page, id)).toHaveAttribute('data-side', 'after');
    expect(await odds(page)).toBe(oddsFor(ix.desk).of(positionOf(ix, all).left));
  });

  test('Suggest offers three trades and lays one on the board, which is recorded', async ({ page }) => {
    await openScreen(page, 'tradedesk');
    await page.getByRole('button', { name: 'Reset' }).click({ timeout: 2000 }).catch(() => undefined); // only when a draft is on the board
    await page.getByTestId('td-bar').getByRole('button', { name: 'Suggest' }).click();
    const offers = page.getByTestId('td-offer');
    await expect(offers).toHaveCount(3);
    const sets = await offers.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.moved!));
    expect(new Set(sets).size).toBe(3);
    await shot(page, '04-suggest');
    const second = offers.nth(1); const promised = Number(await second.getAttribute('data-odds'));
    await second.getByRole('button', { name: /^Try it/ }).click();
    for (const id of sets[1].split(',')) await expect(card(page, id)).toHaveAttribute('data-side', 'after');
    expect(await odds(page)).toBe(promised);
    await shot(page, '05-laid-out');

    await page.getByRole('button', { name: 'Record this trade' }).click();
    await page.getByLabel('Why this trade, in a sentence or two').fill('The pilot sites do not need these on the first day.');
    await page.getByRole('button', { name: 'Record the trade' }).click();
    const trade = page.getByTestId('td-trade').first();
    await expect(trade).toHaveAttribute('data-state', 'proposed');
    await expect(trade).toContainText('The pilot sites do not need these on the first day.');
    await expect(trade).toContainText(/Proposed by .+ \(author\)/);
    const t = (await load()).trades[0];
    expect(t.items.map((i) => i.id).join()).toBe(sets[1]); expect(t.oddsAfter).toBe(promised);
  });
});

test.describe('as a reviewer', () => {
  test.use({ storageState: stateFile('reviewer') });
  test('agrees, and the log shows who', async ({ page }) => {
    await openScreen(page, 'tradedesk');
    const trade = page.getByTestId('td-trade').first();
    await expect(trade.getByRole('button', { name: 'Apply to the plan' })).toHaveCount(0);
    await trade.getByRole('button', { name: 'I agree' }).click();
    await expect(trade).toHaveAttribute('data-state', 'agreed');
    await expect(trade.getByTestId('td-agreed')).toContainText(/Agreed by .+ \(reviewer\) on/);
    await expect(trade.getByRole('button', { name: 'I agree' })).toHaveCount(0);
    await trade.scrollIntoViewIfNeeded(); await shot(page, '06-log');
  });
});

test.describe('as a viewer', () => {
  test.use({ storageState: stateFile('viewer') });
  test('can move cards to explore, but cannot record or agree', async ({ page }) => {
    const { c } = free(indexDesk(await load()));
    await openScreen(page, 'tradedesk');
    await card(page, c.id).getByRole('button', { name: `Move ${c.id} after go-live` }).click();
    await expect(card(page, c.id)).toHaveAttribute('data-side', 'after');
    const record = page.getByRole('button', { name: 'Record this trade' });
    await expect(record).toBeDisabled();
    await expect(page.getByTestId('td-trade').first().getByRole('button', { name: 'I agree' })).toBeDisabled();
  });
});

test.describe('as an admin', () => {
  test.use({ storageState: stateFile('admin') });
  test.afterAll(async () => { // whatever happened above, the plan is left as it was for the specs after this one
    const c = await api('admin');
    for (const t of (await getJson<Desk>(c, url)).trades) if (t.state === 'applied') await c.post(`${url}/trades/${t.id}/undo`);
    await c.dispose();
  });
  test('applies the trade to the plan, sees it there, and undoes it', async ({ page }) => {
    const c = await api('admin');
    type Plan = { afterGoLive?: { id: string; reason: string }[]; release: { goLive?: string } };
    const before = await getJson<Plan>(c, `/api/projects/${KEY}/plan`);
    await openScreen(page, 'tradedesk');
    const trade = page.getByTestId('td-trade').first();
    await trade.getByRole('button', { name: 'Apply to the plan' }).click();
    await expect(trade).toHaveAttribute('data-state', 'applied');
    const t = (await load()).trades[0] as Trade;
    const after = await getJson<Plan>(c, `/api/projects/${KEY}/plan`);
    for (const id of t.storyIds) expect(after.afterGoLive!.find((s) => s.id === id)?.reason, id).toMatch(/^Moved after go-live by the trade agreed on /);
    expect(after.release.goLive! < before.release.goLive!).toBe(true);
    await openScreen(page, 'plan');
    await expect(page.getByText(/Moved after go-live by the trade agreed on /).first()).toBeVisible();
    await page.getByText(/Moved after go-live by the trade agreed on /).first().scrollIntoViewIfNeeded(); await shot(page, '07-plan');
    await page.getByRole('link', { name: 'Open the scope trading desk' }).click();
    await page.getByRole('button', { name: 'Undo: take it out of the plan' }).click();
    await expect(page.getByTestId('td-trade').first()).toHaveAttribute('data-state', 'agreed');
    expect(await getJson<Plan>(c, `/api/projects/${KEY}/plan`)).toEqual(before);
    await c.dispose();
  });
});
