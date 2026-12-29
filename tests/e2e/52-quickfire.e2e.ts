// Quick-fire cards: deal from the rules, pick by mouse and by keyboard, undo at once and later, flag, skip, finish, and
// what a viewer sees. No model is called. Relies on the sample project loaded by 02-pipeline, and puts every question back
// as it was. FORGE_SHOTS=<folder> also saves screenshots.
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { QuestionHolds } from '../../shared/holds.ts';
import type { QuickCard, QuickDeck } from '../../shared/quickfire.ts';
import { api, getJson, KEY, openScreen, postJson, stateFile } from './helpers.ts';

const SHOTS = process.env.FORGE_SHOTS;
const BASE = `/api/projects/${KEY}/quick-fire`;
const deckOf = (ctx: APIRequestContext) => getJson<QuickDeck>(ctx, BASE);
const holdsOf = (ctx: APIRequestContext) => getJson<QuestionHolds>(ctx, `/api/projects/${KEY}/question-holds`);
type Question = { id: string; rev: number; assumption: boolean; data: { question: string; answer?: string; answeredBy?: string } };
const questions = (ctx: APIRequestContext) => getJson<Question[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`);
const question = async (ctx: APIRequestContext, id: string) => (await questions(ctx)).find((q) => q.id === id)!;
const card = (page: Page) => page.getByTestId('qf-card');
const armed = async (page: Page, id?: string) => { if (id) await expect(card(page)).toHaveAttribute('data-card-id', id); await expect(card(page)).toHaveAttribute('data-armed', '1'); };
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); } };
const inDeck = (d: QuickDeck) => d.cards.filter((c) => c.state === 'ready');
async function putBack(ctx: APIRequestContext) {
  for (const c of (await deckOf(ctx)).cards) {
    if (c.state === 'picked') await postJson(ctx, `${BASE}/cards/${c.id}/undo`);
    if (c.state === 'flagged' || c.state === 'skipped') await postJson(ctx, `${BASE}/cards/${c.id}/return`);
  }
}

test.use({ storageState: stateFile('reviewer'), viewport: { width: 1440, height: 960 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
test.describe.configure({ mode: 'serial' });

test('deal, pick, undo, flag, skip and finish', async ({ page }) => {
  const ctx = await api('reviewer'); const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
  try {
    const start = await questions(ctx);
    await openScreen(page, 'quickfire');
    await page.getByTestId('qf-deal').click();
    await expect(card(page)).toBeVisible();
    let deck = await deckOf(ctx); const order = inDeck(deck);
    expect(order.length).toBeGreaterThanOrEqual(5); // earlier specs in a full run change the sample, so the count is not fixed
    expect((await questions(ctx)).map((q) => q.rev)).toEqual(start.map((q) => q.rev)); // dealing changes no question
    // blocking cards come first, and every worked example has two results that differ
    expect(order.map((c) => c.blocking)).toEqual(order.map((c) => c.blocking).sort((a, b) => Number(b) - Number(a)));
    for (const c of order.filter((x) => x.example)) expect(c.readings.A.result).not.toBe(c.readings.B.result);
    const first = order.find((c) => c.questionId && c.example) as QuickCard; expect(first).toBeTruthy();

    // ---- mouse ----
    while ((await card(page).getAttribute('data-card-id')) !== first.id) { const was = await card(page).getAttribute('data-card-id'); await page.getByTestId('qf-next').click(); await expect(card(page)).not.toHaveAttribute('data-card-id', was!); }
    await armed(page, first.id);
    await expect(page.getByTestId('qf-result-A')).toHaveText(first.readings.A.result!);
    await expect(page.getByTestId('qf-result-B')).toHaveText(first.readings.B.result!);
    await expect(page.getByTestId('qf-consequence')).toContainText(`This answers ${first.questionId}`);
    await shot(page, 'card');
    const before = await holdsOf(ctx); const was = await question(ctx, first.questionId!);
    await page.getByTestId('qf-pick-B').click();
    await expect(page.getByTestId('qf-strip')).toContainText(`${first.questionId} answered`);
    const me = (await getJson<{ user: { displayName: string } }>(ctx, '/api/auth/me')).user.displayName;
    const now = await question(ctx, first.questionId!);
    expect(now.data).toMatchObject({ answer: `${first.readings.B.answer} Chosen from two worked examples on Quick-fire cards.`, answeredBy: me });
    expect(now.assumption).toBe(false);
    await expect(page.getByTestId('qf-who').first()).toContainText(`Picked by ${me}`);

    // the released work is the holds rule before and after, and nothing else
    const after = await holdsOf(ctx); deck = await deckOf(ctx);
    const held = before.questions.find((q) => q.id === first.questionId)?.holds ?? []; const free = held.filter((s) => !after.byStory[s.id]?.length);
    const picked = deck.cards.find((c) => c.id === first.id)!.pick!;
    expect(picked.released).toMatchObject({ stories: free.length, points: free.reduce((n, s) => n + s.points, 0), stillHeld: held.length - free.length });
    expect(deck.work).toMatchObject({ releasedStories: free.length });
    if (!held.length) await expect(page.getByTestId('qf-strip')).toContainText('This answer held up no stories.');
    await expect(page.getByTestId('qf-settled-count')).toHaveText(`1 of ${deck.counts.dealt}`);
    await shot(page, 'after-a-pick');

    // ---- undo at once, by key: the question is what it was ----
    await armed(page);
    await page.keyboard.press('u');
    await expect(page.getByTestId('qf-strip')).toContainText('was undone');
    await armed(page, first.id);
    const back = await question(ctx, first.questionId!);
    expect(back.data).toEqual(was.data); expect(back.assumption).toBe(was.assumption);
    expect((await holdsOf(ctx)).byStory).toEqual(before.byStory);

    // ---- keyboard: a held key answers one card only, then the Questions screen no longer lists the question ----
    await page.keyboard.down('2'); for (let i = 0; i < 12; i++) { await page.keyboard.down('2'); await page.waitForTimeout(100); } await page.keyboard.up('2');
    await expect.poll(async () => (await deckOf(ctx)).counts.picked).toBe(1);
    await page.goto(`/#/p/${KEY}/questions?item=${first.questionId}`);
    await expect(page.getByText(`${first.questionId} is not on this list. It may have been answered or removed.`)).toBeVisible();
    await expect(page.getByTestId('qf-open')).toContainText(/\d+ cards? ready/);

    // ---- later, from the list: undo is still there ----
    await page.getByTestId('qf-open').click();
    await page.getByTestId('qf-settled').getByRole('button', { name: `Undo the answer to ${first.questionId}` }).click();
    await armed(page, first.id);
    expect((await question(ctx, first.questionId!)).data).toEqual(was.data);

    // ---- flag with a note: typing 1, 2, f, s and u writes text and picks nothing ----
    await page.keyboard.press('f');
    await expect(page.getByTestId('qf-note')).toBeFocused();
    await page.keyboard.type('Ask 1 or 2 of us first');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('qf-flagged')).toContainText('Ask 1 or 2 of us first');
    expect((await question(ctx, first.questionId!)).data).toEqual(was.data);
    await armed(page);
    const second = await card(page).getAttribute('data-card-id');
    await page.keyboard.press('s');
    await expect(page.getByTestId('qf-skipped')).toBeVisible();
    await expect(card(page)).not.toHaveAttribute('data-card-id', second!);

    // ---- a requirement nobody had asked about: the pick adds an answered question, undo removes it ----
    deck = await deckOf(ctx); const own = inDeck(deck).find((c) => !c.questionId)!;
    while ((await card(page).getAttribute('data-card-id')) !== own.id) { const id = await card(page).getAttribute('data-card-id'); await page.getByTestId('qf-next').click(); await expect(card(page)).not.toHaveAttribute('data-card-id', id!); }
    await armed(page, own.id);
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('qf-strip')).toContainText('answered');
    const added = (await deckOf(ctx)).cards.find((c) => c.id === own.id)!.pick!;
    expect(added.added).toBe(true);
    expect((await question(ctx, added.questionId)).data.answeredBy).toBe(me);

    // ---- the end of the deck ----
    for (const c of inDeck(await deckOf(ctx)).slice(1)) await postJson(ctx, `${BASE}/cards/${c.id}/skip`);
    await page.reload(); await armed(page);
    await page.keyboard.press('s');
    await expect(page.getByTestId('qf-finish')).toBeVisible();
    await expect(page.getByTestId('qf-finish')).toContainText('Settled');
    await expect(page.getByTestId('qf-summary')).toBeVisible();
    await shot(page, 'finish');
    expect(errors).toEqual([]);

    await putBack(ctx);
    const end = await questions(ctx);
    for (const q of start) expect(end.find((x) => x.id === q.id)?.data, q.id).toEqual(q.data);
  } finally { await putBack(ctx).catch(() => undefined); await ctx.dispose(); }
});

test.describe('as a viewer', () => {
  test.use({ storageState: stateFile('viewer') });
  test('looks through the deck and can change nothing', async ({ page }) => {
    const ctx = await api('viewer'); const deck = await deckOf(ctx);
    await openScreen(page, 'quickfire');
    await expect(page.getByTestId('qf-pick-A')).toBeDisabled();
    await expect(page.getByTestId('qf-pick-B')).toBeDisabled();
    await expect(page.getByTestId('qf-flag')).toBeDisabled();
    await expect(page.getByTestId('qf-skip')).toBeDisabled();
    await expect(page.getByTestId('qf-consequence')).toContainText('Your role is viewer');
    const id = await card(page).getAttribute('data-card-id');
    await page.waitForTimeout(800);
    await page.keyboard.press('1');
    await page.getByTestId('qf-next').click();
    await expect(card(page)).not.toHaveAttribute('data-card-id', id!);
    expect((await ctx.post(`${BASE}/cards/${id}/pick`, { data: { reading: 'A' } })).status()).toBe(403);
    expect((await deckOf(ctx)).counts).toEqual(deck.counts);
    await ctx.dispose();
  });
});
