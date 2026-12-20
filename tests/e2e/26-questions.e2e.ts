// Questions (the open-question queue) on the sample: the rail item, the tiles against the API, roles against Role home,
// poles against Long poles, the role filter over a reload, answering as a reviewer, the follow-up time as an author, and
// a viewer who can only read. Every expected count is read from the API when the test runs.
// Relies on the sample project built by the earlier e2e files, so it only runs after 02-pipeline.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';
import type { LongPole } from '../../shared/longpole.ts';
import type { QuestionQueue } from '../../shared/questionqueue.ts';

test.describe.configure({ mode: 'serial' });

const queue = async () => getJson<QuestionQueue>(await api('viewer'), `/api/projects/${KEY}/question-queue`);
async function openPage(browser: Browser, role: Role, screen = 'questions'): Promise<Page> {
  const context = await browser.newContext({ storageState: stateFile(role), permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await openScreen(page, screen);
  if (screen.startsWith('questions')) await expect(page.getByTestId('qq-role')).toBeVisible();
  return page;
}
const tile = (page: Page, id: string) => page.getByTestId(`qq-tile-${id}`);
const row = (page: Page, id: string) => page.locator(`[data-item="${id}"]`);

test('the rail opens the page, and the tiles equal the API and filter to their count', async ({ browser }) => {
  const q = await queue();
  expect(q.items.length).toBeGreaterThan(0);
  const page = await openPage(browser, 'viewer', 'intake');
  await page.getByRole('link', { name: /^Questions: / }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Questions' })).toBeVisible();
  await expect(page.getByTestId('qq-guardrail')).toContainText('It is not a measure of a person.');
  const want = { open: q.totals.open, assumed: q.totals.assumed, holding: q.totals.holding, 'not-in-a-pack': q.totals.notInAPack, 'follow-up': q.totals.pastFollowUp };
  for (const [id, n] of Object.entries(want)) await expect(tile(page, id).locator('b'), id).toHaveText(String(n));
  await page.getByRole('radio', { name: 'One list' }).click();
  await expect(page.locator('[data-item]')).toHaveCount(q.items.length);
  await tile(page, 'holding').click();
  await expect(tile(page, 'holding')).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, 'holding')).toContainText(`hold up ${q.totals.storiesHeld} stories`);
  await expect(page.locator('[data-item]')).toHaveCount(q.totals.holding);
  await page.context().close();
});

test('counts per role equal Role home, and poles equal Long poles', async () => {
  const q = await queue(); const ctx = await api('viewer');
  const ids = new Set(q.items.map((x) => x.id));
  for (const r of q.roles.filter((x) => x.names?.length)) {
    const home = await getJson<{ waiting: { id: string; kind: string }[] }>(ctx, `/api/projects/${KEY}/home?role=${encodeURIComponent(r.label)}`);
    const n = (kind: string) => home.waiting.filter((w) => w.kind === kind && ids.has(w.id)).length;
    expect([n('question'), n('assumption')], r.label).toEqual([r.open, r.assumed]);
  }
  const all = (await getJson<{ poles: LongPole[] }>(ctx, `/api/projects/${KEY}/plan/long-poles`)).poles;
  const poles = all.filter((p) => p.kind === 'question');
  expect(poles.length).toBeGreaterThan(0);
  expect(Object.fromEntries(q.items.filter((x) => x.pole).map((x) => [x.id, [x.pole!.slack, x.pole!.latestSafe.date]])))
    .toEqual(Object.fromEntries(poles.map((p) => [p.id, [p.slack, p.latestSafe.date]])));
});

test('the chosen role survives a reload, and a group opens from the keyboard', async ({ browser }) => {
  const q = await queue(); const r = [...q.roles].sort((a, b) => b.open + b.assumed - a.open - a.assumed)[0];
  const page = await openPage(browser, 'viewer');
  await page.getByTestId('qq-role').selectOption(r.key);
  await expect(page).toHaveURL(/role=/);
  await page.reload();
  await expect(page.getByTestId('qq-role')).toHaveValue(r.key);
  await expect(page.locator('[data-item]')).toHaveCount(r.open + r.assumed);
  const head = page.getByTestId('qq-group').getByRole('button', { expanded: true }).first();
  await head.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('[data-item]')).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(page.locator('[data-item]')).toHaveCount(r.open + r.assumed);
  await page.context().close();
});

test('Role home shows how long the role has waited and links to its list', async ({ browser }) => {
  const r = (await queue()).roles.find((x) => x.names?.length)!;
  const page = await openPage(browser, 'viewer', 'home');
  await page.getByRole('button', { name: new RegExp(`^${r.label}, `) }).click();
  const notice = page.getByTestId('question-age-notice');
  await expect(notice).toContainText(/questions? waits? on this role\./);
  await notice.getByRole('link').click();
  await expect(page.getByTestId('qq-role')).toHaveValue(r.key);
  await page.context().close();
});

test('a reviewer answers a question here and it leaves the list', async ({ browser }) => {
  const q = await queue();
  const x = q.items.find((i) => i.state === 'open' && !i.holds.length)!;
  expect(x, 'an open question that holds no story').toBeTruthy();
  const page = await openPage(browser, 'reviewer', `questions?item=${x.id}`);
  await expect(row(page, x.id)).toBeFocused();
  await row(page, x.id).getByRole('button', { name: `Answer ${x.id}` }).click();
  const form = page.getByRole('region', { name: 'Lineage of the focused item' }).getByRole('group', { name: `Answer ${x.id}` });
  await form.getByLabel(`Answer to ${x.id}`).fill('Agreed for the test: use the figure in the requirement.');
  await form.getByRole('button', { name: 'Save answer' }).click();
  await expect(row(page, x.id)).toHaveCount(0);
  const after = await queue();
  expect(after.items.some((i) => i.id === x.id)).toBe(false);
  expect(after.totals.answered).toBe(q.totals.answered + 1);
  await page.context().close();
});

test('an author confirms the follow-up time and "placeholder" goes', async ({ browser }) => {
  expect((await queue()).followUp.confirmed).toBe(false);
  const page = await openPage(browser, 'author');
  await expect(tile(page, 'follow-up')).toContainText('placeholder');
  await page.getByRole('button', { name: /^Follow-up time/ }).click();
  const days = page.getByLabel('Follow up after this many working days');
  await days.fill('0'); await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('from 1 to 60');
  await days.fill('7'); await page.getByRole('button', { name: 'Save and confirm' }).click();
  await expect(page.getByTestId('qq-follow-up')).toContainText(/7 working days, set by an author on/);
  await expect(page.getByTestId('questions-screen')).not.toContainText('placeholder');
  await page.context().close();
});

test('a viewer reads, copies and exports, and cannot answer or set the time', async ({ browser }) => {
  const page = await openPage(browser, 'viewer', 'questions?role=all');
  await expect(page.getByTestId('qq-viewer')).toContainText('A reviewer, author or admin can record the answer');
  await expect(page.locator('[data-item]').first()).toBeVisible();
  await expect(page.locator('[data-item]').getByRole('button', { name: /^(Answer|Confirm or answer)/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Follow-up time/ }).click();
  await expect(page.getByTestId('qq-follow-up').locator('input')).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.getByTestId('qq-said')).toHaveText('Summary copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`Questions waiting for an answer, ${KEY}`);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(new RegExp(`^${KEY}-questions-.*\\.csv$`));
  // a failed export says so, on screen and aloud
  await page.route('**/question-queue/export.csv*', (r) => r.abort());
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await expect(page.getByRole('alert')).toContainText('The CSV was not exported. The Document Forge server is not answering.');
  await page.unroute('**/question-queue/export.csv*');
  const again = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await again;
  await expect(page.getByTestId('qq-csv-error')).toHaveCount(0);
  const put = await (await api('viewer')).put(`/api/projects/${KEY}/question-queue/follow-up`, { data: { days: 9 } });
  expect(put.status()).toBe(403);
  await page.context().close();
});
