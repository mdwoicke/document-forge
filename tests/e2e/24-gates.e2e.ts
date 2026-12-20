// Plan > Review gates on the sample: suggestions with the quoted words, the placeholder notice, confirming and dismissing
// as a reviewer, a lead time saved by an author, the CSV and the copied summary, and a viewer who can only read.
// Dates are worked out against the real day, so only the wording is checked, never whether a date has passed.
// Relies on the sample project built by the earlier e2e files, so it only runs after 02-pipeline.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';
import type { GateRow, GatesReport } from '../../shared/gates.ts';

test.describe.configure({ mode: 'serial' });

async function openGates(browser: Browser, role: Role, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const context = await browser.newContext({ storageState: stateFile(role), permissions: ['clipboard-read', 'clipboard-write'], viewport });
  const page = await context.newPage();
  await openScreen(page, 'plan');
  // the tab sits in the bar, or in the "More" menu when the window is narrow
  const tab = page.getByRole('tab', { name: /^Review gates/ });
  if (await tab.isVisible()) await tab.click();
  else { await page.locator('.tabs-more-btn').first().click(); await page.getByRole('menuitem', { name: /^Review gates/ }).click(); }
  await expect(page.getByTestId('gates-header')).toBeVisible();
  return page;
}
const report = async () => getJson<GatesReport>(await api('viewer'), `/api/projects/${KEY}/gates`);
/** Show one review type and open the request line a row sits in. */
async function showRow(page: Page, r: GateRow) {
  await page.getByLabel('Review', { exact: true }).selectOption(r.typeId);
  const line = page.locator(`[data-type="${r.typeId}"] .gates-line[data-sprint="${r.sprint?.number ?? 'none'}"]`);
  const btn = line.locator('.gates-line-btn');
  if (await btn.getAttribute('aria-expanded') === 'false') await btn.click();
  return line.locator(`[data-row-key="${r.typeId}-${r.itemId}"]`);
}

test('the tab shows suggestions, the quoted words and the placeholder notice, and counts no request', async ({ browser }) => {
  const r = await report();
  expect(r.rows.length).toBeGreaterThan(0);
  expect(r.counts.requests).toBe(0);
  // the rules stay selective: no review type claims half the backlog
  for (const t of r.types) expect(r.rows.filter((x) => x.typeId === t.id).length, t.name).toBeLessThan(r.items.length / 2);

  const page = await openGates(browser, 'viewer');
  await expect(page.getByTestId('gates-placeholder')).toContainText('Lead times are placeholders until someone who knows them sets them.');
  await expect(page.getByTestId('gates-header')).toContainText('No review requests are confirmed yet.');
  await expect(page.getByTestId('gates-header')).toContainText(`${r.counts.suggested} suggestions are waiting for a person`);
  const dated = r.rows.find((x) => x.requestBy && x.hits.some((h) => h.marks.length))!;
  const row = await showRow(page, dated);
  await expect(row.getByTestId('gates-request-by')).toContainText(/^Provisional request date \d+ \w+ \d{4}, from a placeholder lead time/);
  const h = dated.hits.find((x) => x.marks.length)!;
  await expect(row.locator('mark').first()).toHaveText(h.quote.slice(h.marks[0].at, h.marks[0].at + h.marks[0].length));
  await page.context().close();
});

test('a viewer reads and exports, and has nothing to press that changes anything', async ({ browser }) => {
  const r = await report();
  const page = await openGates(browser, 'viewer');
  await showRow(page, r.rows[0]);
  await expect(page.getByTestId('review-gates').getByRole('button', { name: /^(Confirm|Dismiss the|Add a review|Reopen|Save)/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Lead times/ }).click();
  await expect(page.locator('[data-lead]')).toHaveCount(6);
  await expect(page.locator('[data-lead] input')).toHaveCount(0);
  await expect(page.locator('[data-lead="security"]')).toContainText('10 working days, placeholder, not confirmed');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(file.suggestedFilename()).toMatch(new RegExp(`^${KEY}-review-gates-.*\\.csv$`));
  await page.context().close();

  const ctx = await api('viewer');
  expect((await ctx.post(`/api/projects/${KEY}/gates/flags`, { data: { itemId: r.rows[0].itemId, typeId: r.rows[0].typeId, action: 'confirm' } })).status()).toBe(403);
  expect((await ctx.put(`/api/projects/${KEY}/gates/types/security`, { data: { leadDays: 3 } })).status()).toBe(403);
});

test('a reviewer confirms with the keyboard, dismisses with a reason and takes it back', async ({ browser }) => {
  const r = await report();
  const [a, b] = r.rows.filter((x) => x.typeId === 'security' && x.sprint);
  const page = await openGates(browser, 'reviewer');
  let row = await showRow(page, a);
  await row.getByRole('button', { name: `Confirm the security review for ${a.itemId}` }).focus();
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('data-state', 'confirmed');
  await expect(row).toBeFocused();
  await expect(row).toContainText('Confirmed by a reviewer on ');
  await expect(row.getByTestId('gates-request-by')).toContainText('from a placeholder lead time');
  await expect(page.getByTestId('gates-header')).not.toContainText('No review requests are confirmed yet.');

  row = await showRow(page, b);
  await row.getByRole('button', { name: `Dismiss the security review for ${b.itemId}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Dismiss', exact: true })).toBeDisabled();
  await dialog.getByLabel('Why is this review not needed?').fill('Covered by the platform review');
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('radio', { name: 'Dismissed 1' }).click();
  const gone = page.locator(`[data-row-key="security-${b.itemId}"]`);
  await expect(gone).toContainText('Dismissed by a reviewer on ');
  await expect(gone).toContainText('Covered by the platform review');
  await gone.getByRole('button', { name: /^Reopen/ }).click();
  await expect(page.getByRole('radio', { name: 'Dismissed 0' })).toBeVisible();
  expect((await report()).counts).toMatchObject({ confirmed: 1, dismissed: 0, requests: 1 });
  // an author changes it while this page still shows the old state: the reviewer's click changes nothing and says why
  const other = await api('author');
  expect((await other.post(`/api/projects/${KEY}/gates/flags`, { data: { itemId: b.itemId, typeId: 'security', action: 'confirm', expectedState: 'suggested' } })).status()).toBe(200);
  await page.getByRole('radio', { name: /^All/ }).click();
  row = await showRow(page, b);
  await row.getByRole('button', { name: /^Dismiss/ }).click();
  await dialog.getByLabel('Why is this review not needed?').fill('Not needed');
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.locator('.toast').last()).toContainText('was confirmed by an author after you opened this page');
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveAttribute('data-state', 'confirmed');
  await expect(row).toContainText('Confirmed by an author on ');
  await row.getByRole('button', { name: /^Reopen/ }).click();
  await expect(row).toHaveAttribute('data-state', 'suggested');
  // a reviewer reads the lead times but does not set them
  await page.getByRole('button', { name: /^Lead times/ }).click();
  await expect(page.locator('[data-lead] input')).toHaveCount(0);
  await page.context().close();
});

test('an author saves a lead time, and the word placeholder goes from that review only', async ({ browser }) => {
  const page = await openGates(browser, 'author', { width: 1024, height: 900 });
  await page.getByRole('button', { name: /^Lead times/ }).click();
  const sec = page.locator('[data-lead="security"]');
  await expect(sec.getByTestId('gates-lead-status')).toHaveText('Placeholder, not confirmed');
  await sec.getByLabel('Security review: lead time in working days').fill('300');
  await expect(sec.getByRole('button', { name: /^Save/ })).toBeDisabled();
  await sec.getByLabel('Security review: lead time in working days').fill('15');
  await page.keyboard.press('Enter');
  await expect(sec.getByTestId('gates-lead-status')).toHaveText(/^Set by an author on \d+ \w+ \d{4}$/);
  await expect(page.locator('[data-type="security"] .gates-lead-note')).toHaveText('Lead time: 15 working days');
  await expect(page.locator('[data-type="privacy"] .gates-lead-note')).toContainText('placeholder');
  await expect(page.getByTestId('gates-header')).not.toContainText('placeholder');
  await expect(page.getByTestId('gates-placeholder')).toBeVisible();

  await page.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.locator('.toast.green').last()).toContainText('Summary copied');
  const text = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'); // Windows gives CRLF back
  expect(text).toContain('- Security review: 15 working days\n');
  expect(text).toContain('- Privacy review: 10 working days, placeholder, not confirmed');
  expect(text.split('\n').find((l) => l.startsWith('- Security review: ') && /request/.test(l))).not.toContain('placeholder');
  // a review switched off while it is picked: the page goes back to all reviews, and its decisions are kept
  await page.getByLabel('Review', { exact: true }).selectOption('security');
  await sec.getByRole('checkbox').click(); // changes once the server has saved it
  await expect(page.locator('[data-type="security"]')).toHaveCount(0);
  await expect(page.locator('[data-type="privacy"]')).toBeVisible();
  await expect(page.getByTestId('gates-hidden')).toHaveText('Security review is switched off for this project. 1 confirmed item is hidden.');
  await sec.getByRole('checkbox').click();
  await expect(page.locator('[data-type="security"]')).toContainText('1 confirmed');
  // nothing on the page is wider than the window
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // add a review the words did not suggest, then take it off again
  const r = await report();
  const item = r.items.find((i) => !r.rows.some((x) => x.itemId === i.id && x.typeId === 'legal'))!;
  await page.getByRole('button', { name: 'Add a review' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Review', { exact: true }).selectOption('legal');
  await dialog.getByLabel('Story, or a requirement with no story').fill(item.id);
  await dialog.getByLabel('Why is it needed?').fill('The partner contract covers this work');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const added = (await report()).rows.find((x) => x.itemId === item.id && x.typeId === 'legal')!;
  expect(added).toMatchObject({ state: 'confirmed', origin: 'person' });
  const row = await showRow(page, added);
  await expect(row).toContainText('Added by a person');
  await row.getByRole('button', { name: /^Remove/ }).click();
  await expect(row).toHaveCount(0);
  await page.context().close();

  const audit = await getJson<{ action: string }[]>(await api('admin'), '/api/audit');
  for (const a of ['gates.lead-time', 'gates.flag-confirm', 'gates.flag-dismiss', 'gates.flag-reopen', 'gates.flag-add']) expect(audit.some((x) => x.action === a), a).toBe(true);
});
