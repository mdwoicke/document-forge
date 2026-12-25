// Ask Forge: open the chat, pick a project, press a ready-made question, see a chart at once, find the conversation
// again after a reload, and clear it. Nothing here calls a model: a ready-made question is answered from the data.
// Relies on the sample project loaded by 02-pipeline, as the other late specs do.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { AskEvent, AskProject, AskSuggestion, AskSuggestions, AskThread } from '../../shared/ask.ts';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

const CHARTS = ['bars', 'ring', 'stacked', 'line', 'stages'];
const clear = async (ctx: APIRequestContext) => { const r = await ctx.delete(`/api/projects/${KEY}/ask/thread`); expect(r.ok(), await r.text()).toBeTruthy(); };
const overlap = (page: Page, a: string, b: string) => page.evaluate(([x, y]) => {
  const p = document.querySelector(x)!.getBoundingClientRect();
  return [...document.querySelectorAll(y)].some((e) => { const q = e.getBoundingClientRect(); return p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top; });
}, [a, b] as const);

test.use({ storageState: stateFile('admin') });

test('Ask Forge answers a ready-made question with a chart, keeps the conversation and clears it', async ({ page }) => {
  const ctx = await api('admin');
  try {
    await clear(ctx);
    const projects = await getJson<AskProject[]>(ctx, '/api/ask/projects');
    const project = projects.find((p) => p.key === KEY)!;
    const suggest = await getJson<AskSuggestions>(ctx, `/api/projects/${KEY}/ask/suggestions`);

    // which starter draws a chart depends on the data, so ask the server rather than naming one here
    let pick: AskSuggestion | undefined;
    for (const s of suggest.starters) {
      const r = await ctx.post(`/api/projects/${KEY}/ask`, { data: { question: s.question, suggestionId: s.id } });
      const events = (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as AskEvent);
      const done = events.find((e) => e.type === 'answer');
      if (done?.type === 'answer' && done.answer.blocks.some((b) => CHARTS.includes(b.type))) { pick = s; break; }
    }
    expect(pick, 'at least one starter question should be answered with a chart').toBeTruthy();
    await clear(ctx);

    // from a page with no project: the pill, then the project from the list
    await page.goto('/#/projects');
    await page.getByTestId('ask-pill').click();
    const panel = page.getByTestId('ask-panel');
    await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeFocused();
    await panel.getByTestId('ask-project').click();
    await panel.getByRole('option').filter({ hasText: project.name }).first().click();
    await expect(panel.getByTestId('ask-project')).toContainText(project.name);

    await panel.locator('.ask-chip').filter({ hasText: pick!.label }).first().click();
    const answer = panel.getByTestId('ask-answer');
    await expect(answer).toHaveCount(1, { timeout: 5000 });
    await expect(answer.locator('.ask-bars, .ask-ring, .ask-stack, .ask-line, .ask-stages').first()).toBeVisible();
    await answer.getByText('How I got this').click();
    await expect(answer.getByText('Answered from the project data')).toBeVisible();

    // it stays open across pages and stays clear of the approval bar
    await openScreen(page, 'understand');
    await expect(answer).toHaveCount(1);
    await expect.poll(() => overlap(page, '[data-testid=ask-panel]', '.work > .gate-slot, .work > .gate'), { message: 'it glides clear of the approval bar', timeout: 3000 }).toBe(false);

    await page.reload();
    await expect(answer).toHaveCount(1);
    await expect(panel.locator('.ask-me')).toHaveText(pick!.question);

    await panel.getByRole('button', { name: 'Clear chat' }).click();
    await panel.getByRole('button', { name: 'Clear it' }).click();
    await expect(answer).toHaveCount(0);
    await expect(panel.locator('.ask-chip').first()).toBeVisible();
    expect((await getJson<AskThread>(ctx, `/api/projects/${KEY}/ask/thread`)).turns).toHaveLength(0);

    // Esc closes it, and the pill has the focus and is clear of the approval bar
    await panel.getByRole('textbox', { name: 'Your question' }).focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-pill')).toBeFocused();
    await expect.poll(() => overlap(page, '[data-testid=ask-pill]', '.work > .gate-slot, .work > .gate'), { message: 'it glides clear of the approval bar', timeout: 3000 }).toBe(false);
  } finally {
    await clear(ctx);
    await ctx.dispose();
  }
});
