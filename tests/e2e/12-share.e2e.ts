// Share packs: prepare a questions pack through the review editor (rewording the ask and one question's context),
// save it, see it listed and its saved preview, import a pasted reply, record one answer, and see it answered.
// A viewer can read but cannot prepare or record.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

interface Overview { offers: { kind: string; audiences: { key: string; label: string; items: number }[] }[]; packs: { id: string; audienceKey: string; title: string; items: { ref: string; itemKind: string }[] }[] }
interface QNode { id: string; data: { question: string; answer?: string } }

test.use({ storageState: stateFile('reviewer') });

const ASK = 'Please answer each question below in a line or two. E2E reworded ask.';
const CONTEXT = 'E2E reworded context: does the file wait or is it rejected?';
const ANSWER = 'E2E answer from the pasted reply.';

test('a questions pack is reviewed, edited, saved, and its reply recorded', async ({ page }) => {
  const ctx = await api('reviewer');
  const ov = await getJson<Overview>(ctx, `/api/projects/${KEY}/share`);
  const offer = ov.offers.find((o) => o.kind === 'questions');
  test.skip(!offer?.audiences.length, 'The sample has no open questions to share.');
  const aud = offer!.audiences[0];

  await openScreen(page, 'share');
  await page.getByRole('button', { name: `Review the questions pack for ${aud.label}` }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.locator('.pe-opening')).toBeVisible();

  // reword the ask
  await dlg.getByRole('button', { name: /^What we need from you:/ }).click();
  await dlg.locator('.pe-input').fill(ASK);
  await dlg.locator('.pe-input').press('Control+Enter');
  await expect(dlg.locator('.pe-field.edited')).toContainText(ASK);

  // reword one question's context: the first editable cell of the first row of the reply table
  const firstRow = dlg.locator('.pe-table tbody tr').first();
  const ref = (await firstRow.locator('.pe-locked').first().locator('span').first().innerText()).trim();
  await firstRow.locator('.pe-text.editable').filter({ hasNotText: /^(Yes|No)$/ }).first().click();
  await dlg.locator('.pe-input').fill(CONTEXT);
  await dlg.locator('.pe-input').press('Control+Enter');
  await expect(firstRow).toContainText(CONTEXT);
  // reference and answer cells are locked
  await expect(firstRow.locator('.pe-locked').first()).toHaveAttribute('title', /Reference/);

  await dlg.getByRole('button', { name: 'Save pack' }).click();
  await expect(page.locator('.toast.green')).toContainText(/-PK-\d+ is saved/);
  const after = await getJson<Overview>(ctx, `/api/projects/${KEY}/share`);
  const pack = after.packs.find((p) => p.audienceKey === aud.key && !ov.packs.some((o) => o.id === p.id))!;
  expect(pack).toBeTruthy();
  await dlg.getByRole('button', { name: 'Close', exact: true }).last().click();

  // listed, and its saved preview shows the edited wording
  await page.getByRole('tab', { name: /Packs/ }).click();
  const card = page.locator('.share-pack').filter({ hasText: pack.id });
  await expect(card).toContainText(aud.label);
  await card.getByRole('button', { name: `Preview or edit ${pack.id}` }).click();
  await expect(page.getByRole('dialog').locator('.pe-opening')).toContainText(ASK);
  await expect(page.getByRole('dialog').locator('.pe-table')).toContainText(CONTEXT);
  const preview = await getJson<{ pack: { ask: string } }>(ctx, `/api/projects/${KEY}/share/packs/${pack.id}/preview`);
  expect(preview.pack.ask).toBe(ASK);
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();

  // import a pasted reply and record that one answer
  await card.getByRole('button', { name: `Import a reply to ${pack.id}` }).click();
  const imp = page.getByRole('dialog');
  await imp.getByRole('radio', { name: 'Pasted email text' }).click();
  await imp.getByLabel('The reply email, pasted').fill(`Hello,\n\n${ref}: ${ANSWER}\n\nThanks`);
  await imp.getByRole('button', { name: 'Read the reply' }).click();
  await expect(imp.getByRole('textbox', { name: `Reply for ${ref}`, exact: true })).toHaveValue(ANSWER);
  await imp.getByRole('checkbox', { name: `Record the reply for ${ref}` }).check();
  await imp.getByLabel('Who replied (a name or a role)').fill(aud.label);
  await imp.getByRole('button', { name: /Record selected answers/ }).click();
  await expect(imp).toContainText(`Recorded: ${ref}.`);
  await expect.poll(async () => (await getJson<QNode>(ctx, `/api/projects/${KEY}/nodes/${ref}`)).data.answer ?? '').toContain(ANSWER);
  expect((await getJson<QNode>(ctx, `/api/projects/${KEY}/nodes/${ref}`)).data.answer).toContain(pack.id);

  // the Quality screen shows it answered
  await imp.getByRole('button', { name: 'Close', exact: true }).last().click();
  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /questions/i }).click().catch(() => undefined);
  await expect(page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${ref}$`) }) })).toContainText(ANSWER);
  await ctx.dispose();
});

test('a viewer can read packs but cannot prepare or record', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: stateFile('viewer') });
  const page = await ctx.newPage();
  await openScreen(page, 'share');
  const review = page.getByRole('button', { name: /^Review the .* pack for / }).first();
  if (await review.count()) await expect(review).toBeDisabled();
  await page.getByRole('tab', { name: /Packs/ }).click();
  const card = page.locator('.share-pack').first();
  test.skip(!(await card.count()), 'No saved pack to check.');
  await expect(card.getByRole('button', { name: /^Delete / })).toBeDisabled();
  await card.getByRole('button', { name: /^Import a reply to / }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('radio', { name: 'Pasted email text' }).click();
  await expect(dlg.getByRole('button', { name: 'Read the reply' })).toBeDisabled();
  await ctx.close();
});
