// Objectives on the sample: the five objectives in the BRD's own words, nothing counted before a person confirms it, an
// objective and two links confirmed as an author, the lists behind a figure, the source, the exports, and a viewer who
// can only read. Earlier files may push to the stand-in Jira, record results or bring in a new BRD version, so what
// depends on them is compared with the API, never with a constant.
// Relies on the sample project built by the earlier e2e files, so it only runs after 02-pipeline.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { api, getJson, KEY, openScreen, postJson, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';
import type { Objective, ObjectivesReport } from '../../shared/objectives.ts';
import type { TraceLinks } from '../../shared/tracelinks.ts';

test.describe.configure({ mode: 'serial' });

const BASE = `/api/projects/${KEY}/objectives`;
const report = async () => getJson<ObjectivesReport>(await api('viewer'), BASE);
const card = (page: Page, key: string) => page.locator(`[data-objective="${key}"]`);
async function open(browser: Browser, role: Role, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const context = await browser.newContext({ storageState: stateFile(role), viewport, acceptDownloads: true });
  const page = await context.newPage();
  await openScreen(page, 'objectives');
  await expect(page.getByTestId('objectives-header')).toBeVisible();
  return page;
}
const suggestedOf = (o: Objective) => o.links.filter((l) => l.state === 'suggested').map((l) => l.reqId);

/** Leave nothing counted for the files after this one. A link confirmed here stays on record as removed. */
async function reset() {
  const admin = await api('admin');
  for (const o of (await report()).objectives) {
    if (o.state !== 'confirmed') continue;
    for (const l of o.links) if (l.state === 'confirmed') await postJson(admin, `${BASE}/${o.key}/links`, { reqId: l.reqId, action: 'remove' });
    await postJson(admin, `${BASE}/${o.key}/decide`, { action: 'reopen' });
  }
}
test.afterAll(reset);

test('finds the five objectives with their source, and counts nothing before a person confirms', async ({ browser }) => {
  const r = await report();
  expect(r.objectives.map((o) => o.sourceRef)).toEqual(['OBJ-1', 'OBJ-2', 'OBJ-3', 'OBJ-4', 'OBJ-5']);
  expect(r.objectives.every((o) => o.state === 'suggested' && !o.figures && o.requirements === 0 && !!o.source?.sentenceId)).toBe(true);
  expect(r.totals.suggestedLinks).toBeGreaterThan(0);
  expect(r.totals).toMatchObject({ confirmed: 0, tied: 0, untied: r.totals.requirements });

  const page = await open(browser, 'author');
  await expect(page.locator('[data-objective]')).toHaveCount(5);
  for (const o of r.objectives) {
    await expect(card(page, o.key)).toContainText(o.text);
    await expect(card(page, o.key)).toContainText('Confirm this is an objective to see its figures.');
  }
  await expect(page.locator('[data-figure]')).toHaveCount(0);
  // the definitions are open on the first visit
  await expect(page.getByText('At least one story builds the requirement.')).toBeVisible();
  // the source opens at the row it was read from
  await card(page, 'OBJ-1').getByRole('button', { name: /section/ }).click();
  await expect(page.locator(`.source [data-sid="${r.objectives[0].source!.sentenceId}"]`)).toBeInViewport();
  await page.context().close();
});

test('an author confirms an objective and two links, and the figures follow with no data where there is none', async ({ browser }) => {
  const before = await report();
  // whichever objective has two suggestions: which one depends on what was decided before
  const o = before.objectives.find((x) => x.state === 'suggested' && suggestedOf(x).length >= 2)!;
  expect(o).toBeTruthy();
  const key = o.key;
  const stated = o.links.filter((l) => l.counts).length;
  const two = suggestedOf(o).slice(0, 2);

  const page = await open(browser, 'author');
  const c = card(page, key);
  await c.getByRole('button', { name: `Confirm ${key} as an objective` }).click();
  await expect(c).toContainText('Confirmed');
  expect((await report()).objectives.find((x) => x.key === key)!.requirements).toBe(stated);
  await c.getByTestId('objective-suggested').locator('summary').click();
  for (const id of two) {
    await c.getByRole('button', { name: `Confirm that ${id} serves ${key}` }).click();
    await expect(c.locator(`[data-link="${id}"][data-state="confirmed"]`)).toHaveCount(1);
  }

  const after = await report();
  const now = after.objectives.find((x) => x.key === key)!;
  expect(now.requirements).toBe(stated + 2);
  expect(after.totals.untied).toBe(before.totals.untied - stated - 2);
  await expect(page.locator('#objectives-untied')).toContainText(`${after.totals.untied} of ${after.totals.requirements}`);
  for (const f of now.figures!) await expect(c.locator(`[data-figure="${f.key}"]`)).toContainText(f.text);

  const { evidence } = await getJson<TraceLinks>(await api('viewer'), `/api/projects/${KEY}/trace-links`);
  const tested = c.locator('[data-figure="tested"]');
  if (evidence !== 'real') {
    await expect(tested).toContainText('No data');
    await expect(tested).toContainText(evidence === 'none' ? 'No test results yet.' : "Only the sample's reference run exists; it is not counted.");
    await expect(tested).not.toContainText(/\b0\b|%/);
  }

  // the list behind a figure: opened and closed from the keyboard, and focus comes back
  const backlog = c.locator('[data-figure="backlog"]');
  await backlog.focus();
  await page.keyboard.press('Enter');
  const list = page.getByRole('dialog');
  await expect(list).toContainText(two[0]);
  await expect(list.getByRole('link', { name: 'See the full trace row' }).first()).toHaveAttribute('href', new RegExp(`#/p/${KEY}/traceability\\?item=REQ-`));
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(backlog).toBeFocused();
  await page.context().close();
});

test('dismissing a found objective asks why, removing a stated link shows on the card, and only strong matches go in bulk', async ({ browser }) => {
  const author = await api('author');
  const free = (await report()).objectives.filter((o) => o.state === 'suggested' && o.origin === 'document');
  const statedOne = free.find((o) => o.links.some((l) => l.state === 'stated' && l.counts))!;
  const other = free.find((o) => o.key !== statedOne.key)!;
  const page = await open(browser, 'author');

  await card(page, other.key).getByRole('button', { name: /^Dismiss/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Say why it is not one.');
  await expect(dialog.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('It is a rule, not an objective.');
  await dialog.getByRole('button', { name: 'Dismiss' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('objectives')).toContainText('Reason: It is a rule, not an objective.');
  await postJson(author, `${BASE}/${other.key}/decide`, { action: 'reopen' });

  const id = statedOne.links.find((l) => l.state === 'stated' && l.counts)!.reqId;
  await postJson(author, `${BASE}/${statedOne.key}/decide`, { action: 'confirm' });
  await postJson(author, `${BASE}/${statedOne.key}/links`, { reqId: id, action: 'remove', reason: 'It belongs elsewhere.' });
  await page.reload();
  const c = card(page, statedOne.key);
  await expect(c.getByTestId('objective-removed')).toContainText(`${id}. Reason: It belongs elsewhere.`);
  // `add` takes the decision away again, so the stated link is back for the files after this one
  await postJson(author, `${BASE}/${statedOne.key}/links`, { reqId: id, action: 'add' });
  await expect.poll(async () => (await report()).objectives.find((o) => o.key === statedOne.key)!.links.find((l) => l.reqId === id)!.state).toBe('stated');

  const strong = statedOne.links.filter((l) => l.strength === 'strong');
  const weak = statedOne.links.filter((l) => l.strength === 'weak');
  const bulk = c.getByRole('button', { name: `Confirm the ${strong.length} strong matches` });
  await c.getByTestId('objective-suggested').locator('summary').click();
  if (strong.length > 1) await expect(bulk).toBeVisible(); else await expect(c.getByRole('button', { name: /strong matches/ })).toHaveCount(0);
  if (weak.length) await expect(c.locator(`[data-link="${weak[0].reqId}"]`)).toContainText('Weak match');
  await postJson(author, `${BASE}/${statedOne.key}/decide`, { action: 'reopen' });
  await page.context().close();
});

test('the report downloads as Word, PDF and Excel', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  for (const [name, ext] of [['Word', 'docx'], ['PDF', 'pdf'], ['Excel', 'xlsx']]) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('group', { name: 'Export this report' }).getByRole('button', { name }).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`^${KEY}-Objective-delivery-report-\\d{4}-\\d{2}-\\d{2}\\.${ext}$`));
  }
  await page.context().close();
});

test('a viewer reads everything and has nothing to press that changes anything; a reviewer decides links only', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  // each one opened leaves the list, so always take the first that is left
  const closed = page.locator('.obj details:not([open]) > summary');
  while (await closed.count()) await closed.first().click();
  const main = page.getByTestId('objectives');
  await expect(main.getByRole('button', { name: /^(Confirm|Dismiss|Remove|Reopen|Add|Put|Read)/ })).toHaveCount(0);
  await expect(main.getByRole('textbox')).toHaveCount(0);
  const viewer = await api('viewer');
  expect((await viewer.post(`${BASE}/OBJ-1/decide`, { data: { action: 'confirm' } })).status()).toBe(403);
  expect((await viewer.post(`${BASE}/OBJ-4/links`, { data: { reqId: 'REQ-001', action: 'add' } })).status()).toBe(403);
  await page.context().close();

  const confirmed = (await report()).objectives.find((o) => o.state === 'confirmed')!.key;
  const rev = await open(browser, 'reviewer');
  await expect(rev.getByRole('button', { name: /as an objective$/ })).toHaveCount(0);
  await expect(card(rev, confirmed).getByLabel(`Requirement id to tie to ${confirmed}`)).toBeVisible();
  await expect(rev.getByRole('button', { name: 'Read build status from Jira' })).toBeEnabled();
  await rev.context().close();
});

test('nothing runs off the page at 1024 wide', async ({ browser }) => {
  const page = await open(browser, 'author', { width: 1024, height: 800 });
  const over = await page.getByTestId('objectives').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  await page.context().close();
});
