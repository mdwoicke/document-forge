// "Show me on the page": an answer's items light up on their screen, the bar steps through them and hops between
// screens, and selected text or a traced item can be asked about. Nothing here calls a model.
// Relies on the sample project loaded by 02-pipeline, as the other late specs do.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { AskAnswer, AskEvent, AskSuggestion, AskSuggestions, AskThread } from '../../shared/ask.ts';
import { itemsOf, placesOf } from '../../web/src/showme/logic.ts';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin'), deviceScaleFactor: 2 });
const shot = (page: Page, name: string) => (process.env.FORGE_SHOTS ? page.screenshot({ path: `${process.env.FORGE_SHOTS}/${name}.png` }) : undefined);

let ctx: APIRequestContext;
let asked: { s: AskSuggestion; a: AskAnswer }[] = [];
const clear = async () => { expect((await ctx.delete(`/api/projects/${KEY}/ask/thread`)).ok()).toBeTruthy(); };

test.beforeAll(async () => {
  ctx = await api('admin');
  const suggest = await getJson<AskSuggestions>(ctx, `/api/projects/${KEY}/ask/suggestions`);
  for (const s of suggest.groups.flatMap((g) => g.items)) {
    const r = await ctx.post(`/api/projects/${KEY}/ask`, { data: { question: s.question, suggestionId: s.id } });
    const done = (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as AskEvent).find((e) => e.type === 'answer');
    if (done?.type === 'answer') asked.push({ s, a: done.answer });
  }
  await clear();
});
test.afterAll(async () => { await clear(); await ctx.dispose(); });
test.beforeEach(async () => { await clear(); });

/** Ask it for this person, then open the chat on it. */
async function withAnswer(page: Page, s: AskSuggestion, screen: string) {
  await (await ctx.post(`/api/projects/${KEY}/ask`, { data: { question: s.question, suggestionId: s.id } })).text();
  await openScreen(page, screen);
  // the chat remembers that it was open
  const pill = page.getByTestId('ask-pill');
  await expect(pill.or(page.getByTestId('ask-panel'))).toBeVisible();
  if (await pill.isVisible()) await pill.click();
  await expect(page.getByTestId('ask-answer')).toHaveCount(1);
}
const lit = (page: Page) => page.locator('[data-spot="lit"], [data-spot="now"]');
/** The marked item has come to rest inside the work area, below the bar. */
const inView = (page: Page) => expect.poll(() => page.evaluate(() => {
  const e = document.querySelector('[data-spot="now"]')?.getBoundingClientRect(), w = document.querySelector('.work-scroll')!.getBoundingClientRect(), b = document.querySelector('.spot-bar')!.getBoundingClientRect();
  return !!e && e.top < w.bottom && e.bottom > b.bottom;
}), { message: 'the marked item is in view' }).toBe(true);
const opacity = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => Number(getComputedStyle(e).opacity));

test('Show me goes to the screen, lights the items, steps, hops and clears', async ({ page }) => {
  const pick = asked.map((x) => ({ ...x, places: placesOf(itemsOf(x.a)) })).filter((x) => x.places.length > 1 && x.places[0].ids.length > 2).sort((a, b) => Number(b.places[0].screen === 'understand') - Number(a.places[0].screen === 'understand'))[0];
  expect(pick, 'a ready-made answer with items on two screens').toBeTruthy();
  const [first, second] = pick.places;
  await withAnswer(page, pick.s, 'plan');
  await page.getByTestId('show-me').click();

  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}/${first.screen}`));
  const bar = page.getByTestId('spot-bar');
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('spot-line')).toHaveText(/^Showing /);
  await expect(page.getByTestId('spot-live')).toContainText('Press Escape');
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  expect(await lit(page).count()).toBeGreaterThan(0);
  await expect(page.locator('[data-spot="now"]').first()).toBeVisible();
  // exactly the answer's items are lit, and the rest are dimmed
  const wrong = await lit(page).evaluateAll((els, ids) => els.map((e) => (e as HTMLElement).dataset.traceId!).filter((id) => !ids.includes(id)), itemsOf(pick.a).map((i) => i.id));
  expect(wrong).toEqual([]);
  if (await page.locator('[data-spot="dim"]').count()) await expect.poll(() => opacity(page, '[data-spot="dim"]')).toBeLessThan(0.5);
  await inView(page);
  await page.waitForTimeout(900);
  await shot(page, 'spotlight');

  // clear of the chat and of the heading
  const [b, p, h1] = await Promise.all([bar.boundingBox(), page.getByTestId('ask-panel').boundingBox(), page.locator('.work h1').first().boundingBox()]);
  expect(b!.x + b!.width <= p!.x || b!.y + b!.height <= p!.y).toBe(true);
  expect(h1!.y < b!.y || h1!.y >= b!.y + b!.height).toBe(true);

  const now = () => page.locator('[data-spot="now"]').first().getAttribute('data-trace-id');
  const before = await now();
  await bar.getByRole('button', { name: 'Next item' }).click();
  await expect(page.getByTestId('spot-at')).toHaveText(/^2 of /);
  // the mark is painted a frame after the count changes
  await expect.poll(now, { timeout: 1_000, intervals: [20] }).not.toBe(before);

  // a lit item stays lit when it is clicked and its trace opens
  await page.locator('[data-spot="now"] .id').first().click();
  await expect(page.locator('.lineage')).toBeVisible();
  await expect.poll(() => opacity(page, '[data-spot="lit"]')).toBe(1);
  await page.waitForTimeout(400);
  await shot(page, 'spotlight-with-trace');
  const strip = await page.locator('.lineage').boundingBox(); const over = await bar.boundingBox();
  expect(over!.y + over!.height, 'the bar does not cover the trace').toBeLessThanOrEqual(strip!.y);
  // with the trace put away again there is room for the other screens
  await page.locator('.lineage').getByRole('button', { name: 'Close the trace' }).click();

  await bar.getByRole('button', { name: new RegExp(`^${second.label} ${second.ids.length}$`) }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}/${second.screen}`));
  await expect(page.getByTestId('spot-line')).toHaveText(/^(Showing|None|The item)/);

  await page.locator('.work h1').first().click();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(page.locator('[data-spot]')).toHaveCount(0);
});

test('every ready-made answer that has a Show me button lands on lit items, or says plainly what is missing', async ({ page }) => {
  test.setTimeout(240_000);
  const seen = new Set<string>();
  const report: string[] = [];
  for (const { s, a } of asked) {
    const [first] = placesOf(itemsOf(a));
    if (!first || seen.has(first.id)) continue;
    seen.add(first.id);
    await clear();
    await withAnswer(page, s, 'plan');
    await page.getByTestId('show-me').click();
    await expect(page.getByTestId('spot-line')).toHaveText(/^(Showing|None|The item)/, { timeout: 12_000 });
    await expect(page.getByTestId('spot-live')).toContainText('Press Escape');
    const n = await lit(page).evaluateAll((els) => new Set(els.map((e) => (e as HTMLElement).dataset.traceId ?? (e as HTMLElement).dataset.blockId)).size);
    const missing = await page.locator('.spot-missing').allTextContents();
    report.push(`${s.id} -> ${first.id}: ${first.ids.length} wanted, ${n} lit, ${missing[0] ?? 'none missing'}`);
    expect(n > 0 || missing.length > 0, report.at(-1)).toBe(true);
    await page.goto('/#/projects');
    await page.reload();
  }
  console.log(report.join('\n'));
});

test('selected text can be asked about, and the thread remembers it', async ({ page }) => {
  await openScreen(page, 'understand');
  const row = page.locator('.work-scroll tr[data-trace-id]').first();
  await expect(row).toBeVisible();
  const words = await row.evaluate((tr) => {
    const walk = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT); let best: Text | undefined;
    while (walk.nextNode()) { const t = walk.currentNode as Text; if (!best || t.data.length > best.data.length) best = t; }
    const r = document.createRange(); r.selectNodeContents(best!); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); return s.toString();
  });
  const chip = page.getByTestId('ask-selection');
  await expect(chip).toBeVisible();
  await shot(page, 'ask-about-selection');
  await chip.click();
  await expect(chip).toHaveCount(0);
  const panel = page.getByTestId('ask-panel');
  const box = panel.getByRole('textbox', { name: 'Your question' });
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('placeholder', 'What do you want to know about this?');
  await expect(panel.getByTestId('ask-about')).toContainText(words.trim().slice(0, 20));
  await box.fill('What does this mean?');
  await box.press('Enter');
  await expect(panel.getByTestId('ask-answer')).toHaveCount(1, { timeout: 15_000 });
  await expect(panel.getByTestId('ask-about')).toHaveCount(0);
  await page.reload();
  await expect(panel.getByTestId('ask-turn-about')).toContainText('About "');
  await expect(panel.locator('.ask-me')).toHaveText('What does this mean?');
  const t = await getJson<AskThread>(ctx, `/api/projects/${KEY}/ask/thread`);
  expect(t.turns[0].about).toMatchObject({ screen: 'understand' });
  expect(JSON.stringify(await getJson(ctx, `/api/projects/${KEY}/audit`).catch(() => ''))).not.toContain('What does this mean?');
});

test('Q asks about the item in focus, the trace strip has a button, and the About chip can be removed', async ({ page }) => {
  await openScreen(page, 'understand');
  const row = page.locator('.work-scroll tr[data-trace-id]').nth(1);
  const id = (await row.getAttribute('data-trace-id'))!;
  await row.focus();
  await page.keyboard.press('q');
  const panel = page.getByTestId('ask-panel');
  const about = panel.getByTestId('ask-about');
  await expect(about).toContainText(id);
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toHaveValue('');
  await about.getByRole('button', { name: 'Ask about the whole project instead' }).click();
  await expect(about).toHaveCount(0);

  await row.locator('.id').first().click();
  await page.locator('.lineage').getByRole('button', { name: 'Ask about this' }).click();
  await expect(about).toContainText(id);
  await expect.poll(() => about.textContent()).toMatch(new RegExp(`${id} \\S`));
  await shot(page, 'ask-about-item');
  await panel.getByRole('button', { name: 'Where did this come from?' }).click();
  const answer = panel.getByTestId('ask-answer');
  await expect(answer).toHaveCount(1, { timeout: 15_000 });
  await expect(answer).toContainText(`Here is ${id} and what it links to.`);
  await expect(panel.getByTestId('ask-turn-about')).toHaveText(`About ${id}`);
});

test('a collapsed sub-task is opened, and what cannot be shown is listed', async ({ page }) => {
  const backlog = await getJson<{ id: string; title: string; data: { level: number } }[]>(ctx, `/api/projects/${KEY}/nodes?kind=backlog`);
  const subtask = backlog.find((n) => n.data.level === 4)!;
  const answer: AskAnswer = { id: 'made-up', question: 'Which work is late?', blocks: [{ type: 'items', items: [{ id: subtask.id, kind: 'backlog', title: subtask.title }, { id: 'STO-9999', kind: 'backlog', title: 'Not here' }] }], refs: [], followUps: [], mode: 'instant', sources: [], durationMs: 1, at: new Date().toISOString() };
  await page.route(`**/api/projects/${KEY}/ask/thread`, (r) => r.fulfill({ json: { projectKey: KEY, turns: [{ id: 'u', role: 'user', text: answer.question, at: answer.at }, { id: 'a', role: 'assistant', answer, at: answer.at }] } }));
  await openScreen(page, 'backlog');
  await expect(page.locator('.bl-node').first()).toBeVisible();
  await expect(page.locator(`[data-trace-id="${subtask.id}"]`)).toHaveCount(0);
  await page.getByTestId('ask-pill').click();
  await page.getByTestId('show-me').click();
  await expect(page.getByTestId('spot-line')).toHaveText('Showing 1 of 2 items from your answer');
  await inView(page);
  expect(await page.locator('[data-spot="now"]').getAttribute('data-trace-id')).toBe(subtask.id);
  await page.getByRole('button', { name: '1 is not shown on this screen right now' }).click();
  await expect(page.locator('.spot-list')).toContainText('STO-9999');
});

test('a long table in the light theme', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const pick = asked.find((x) => placesOf(itemsOf(x.a))[0]?.id === 'understand')!;
  await withAnswer(page, pick.s, 'plan');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.getByTestId('show-me').click();
  await expect(page.getByTestId('spot-live')).toContainText('Press Escape');
  await inView(page);
  await page.waitForTimeout(500);
  await shot(page, 'spotlight-light');
});

test('on a phone the chat steps aside', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const pick = asked.find((x) => itemsOf(x.a).length > 2)!;
  await withAnswer(page, pick.s, 'plan');
  await page.getByTestId('show-me').click();
  await expect(page.getByTestId('spot-bar')).toBeVisible();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(page.getByTestId('spot-line')).toHaveText(/^(Showing|None|The item)/);
  expect(await page.evaluate(() => document.querySelector('.spot-bar')!.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await inView(page);
  await page.waitForTimeout(600);
  await shot(page, 'phone');
});
