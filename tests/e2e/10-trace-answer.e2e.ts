// Answering a question from inside the trace panel: open the trace on an open question, save an answer there,
// then change it, without leaving the trace.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

interface QNode { id: string; assumption?: boolean; data: { question: string; answer?: string } }

test('an open question is answered and then changed from the trace panel', async ({ page }) => {
  const ctx = await api('author');
  const open = (await getJson<QNode[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`)).filter((q) => !q.data.answer)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0];
  test.skip(!open, 'The sample has no open question.');

  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /questions/i }).click().catch(() => undefined);
  await page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${open.id}$`) }) }).locator('.q-text').click();
  const strip = page.getByRole('region', { name: 'Lineage of the focused item' });
  const form = strip.getByRole('group', { name: `Answer ${open.id}` });
  await expect(form).toContainText('needs an answer');
  await form.getByLabel(`Answer to ${open.id}`).fill('Confirmed by the operations lead: 30 days.');
  await form.getByRole('button', { name: 'Save answer' }).click();
  await expect(page.locator('.toast.green')).toContainText(`Answer to ${open.id} saved`);
  await expect(form).toContainText('Confirmed by the operations lead: 30 days.');
  await expect.poll(async () => (await getJson<QNode>(ctx, `/api/projects/${KEY}/nodes/${open.id}`)).data.answer).toBe('Confirmed by the operations lead: 30 days.');

  await form.getByRole('button', { name: 'Change the answer' }).click();
  await form.getByLabel(`Answer to ${open.id}`).fill('Confirmed by the operations lead: 45 days.');
  await form.getByRole('button', { name: 'Save answer' }).click();
  await expect.poll(async () => (await getJson<QNode>(ctx, `/api/projects/${KEY}/nodes/${open.id}`)).data.answer).toBe('Confirmed by the operations lead: 45 days.');
  // the trace stayed open on the question the whole time
  await expect(strip).toBeVisible();
  await ctx.dispose();
});

test('a viewer sees the question in the trace but cannot answer it', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: stateFile('viewer') });
  const page = await ctx.newPage();
  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /questions/i }).click().catch(() => undefined);
  const card = page.locator('li.question').first();
  test.skip(!(await card.count()), 'The sample has no question.');
  await card.locator('.q-text').click();
  const form = page.getByRole('region', { name: 'Lineage of the focused item' }).getByRole('group', { name: /^Answer Q-/ });
  await expect(form).toBeVisible();
  await expect(form.getByRole('button', { name: /Save answer|Change the answer|Replace with the real answer/ })).toBeDisabled();
  await ctx.close();
});

test('the answer form offers what the requirements say, and Use this fills the box without saving', async ({ page }) => {
  const ctx = await api('author');
  const qs = (await getJson<QNode[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`)).filter((q) => !q.data.answer && /REQ-\d+/.test(q.data.question))
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  test.skip(!qs.length, 'The sample has no open question that names a requirement.');
  const open = qs[0];

  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /questions/i }).click().catch(() => undefined);
  await page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${open.id}$`) }) }).locator('.q-text').click();
  const form = page.getByRole('region', { name: 'Lineage of the focused item' }).getByRole('group', { name: `Answer ${open.id}` });
  const choices = form.getByRole('group', { name: `What the requirements say now for ${open.id}` });
  await expect(choices).toBeVisible();
  await choices.getByRole('button', { name: /^Use REQ-\d+ as the assumption$/ }).first().click();
  await expect(form.getByLabel(`Answer to ${open.id}`)).toHaveValue(/^REQ-\d+ applies as written: /);
  expect((await getJson<QNode>(ctx, `/api/projects/${KEY}/nodes/${open.id}`)).data.answer ?? '').toBe('');
});

test('with the offline mock, drafting a suggestion is offered but switched off, with the reason shown', async ({ page }) => {
  const ctx = await api('author');
  const open = (await getJson<QNode[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`)).filter((q) => !q.data.answer)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0];
  test.skip(!open, 'The sample has no open question.');
  const list = await getJson<{ drafts: unknown[]; unavailable?: string }>(ctx, `/api/projects/${KEY}/question-drafts`);
  expect(list.drafts).toEqual([]);
  expect(list.unavailable).toMatch(/offline mock/);

  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /questions/i }).click().catch(() => undefined);
  const card = page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${open.id}$`) }) });
  await expect(card.getByRole('button', { name: `Draft a suggested assumption for ${open.id}` })).toBeDisabled();
  await expect(card).toContainText('offline mock');
});
