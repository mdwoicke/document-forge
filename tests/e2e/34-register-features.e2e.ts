// Register > Features on a new register project (the synthetic workbook of test-docs/04-requirements-register): the
// proposals from each rule, rename and confirm one, confirm all shown, size, wave, owner and sign-off, remove a row and
// add it back, split, merge, delete, ids that are never reused, a viewer who sees every write control disabled with the
// reason, a reviewer who may record sign-off, and one keyboard-only pass. Needs no other spec.
import { test, expect, type Browser, type Page, type Locator } from '@playwright/test';
import { api, registerProject, registerUrl, signInAs, type Role } from './register-helpers.ts';
import type { FeaturesPage } from '../../shared/reqregister-group.ts';

test.describe.configure({ mode: 'serial' });

let key = '';
const features = async (): Promise<FeaturesPage> => {
  const c = await api('viewer');
  const r = await c.get(`/api/projects/${key}/register/features`);
  expect(r.ok()).toBeTruthy();
  const out = await r.json() as FeaturesPage;
  await c.dispose();
  return out;
};

async function open(browser: Browser, role: Role, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'features'));
  await expect(page.getByTestId('features-counts')).toBeVisible();
  return page;
}
const card = (page: Page, firstRow: string) => page.locator('.feat-card').filter({ has: page.locator('.feat-rowid', { hasText: new RegExp(`^${firstRow}$`) }) }).first();
const said = (page: Page) => page.getByTestId('features-said');
async function openFeature(page: Page, id: string) {
  await page.locator(`[data-feature-open="${id}"]`).click();
  await expect(page.getByTestId('features-detail')).toHaveAttribute('data-feature', id);
}
/** Presses Tab until the locator has the focus. */
async function tabTo(page: Page, target: Locator, max = 250) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('the keyboard never reached the control');
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Dental features e2e' });
  // Solution as the workbook has it, spelled the canonical way, so the Dev rows are those the team typed as Dev
  const c = await api('author');
  const s = await (await c.get(`/api/projects/${key}/register`)).json();
  const r = await c.post(`/api/projects/${key}/register/rows/normalise-solution`, { data: { rev: s.rev } });
  expect(r.ok()).toBeTruthy();
  await c.dispose();
});

test('the tab shows the counts, the sentence and proposals from every rule', async ({ browser }) => {
  const page = await open(browser, 'author');
  const f = await features();
  await expect(page.getByTestId('features-counts')).toContainText(`${f.counts.dev}Dev rows`);
  await expect(page.getByTestId('features-sentence')).toContainText(`${f.counts.dev} Dev rows in this register: 0 in a feature`);
  await expect(page.getByText('A feature groups Dev requirements for sign-off and the developer handshake.')).toBeVisible();
  const seen = new Set<string>();
  for (let i = 0; i < 10; i++) {
    for (const r of await page.locator('.feat-card').evaluateAll((els) => els.map((e) => e.getAttribute('data-rule')))) if (r) seen.add(r);
    const next = page.getByTestId('features-proposals').getByRole('button', { name: 'Next' });
    if (seen.size === 5 || !(await next.isVisible()) || await next.isDisabled()) break;
    await next.click();
  }
  expect([...seen].sort()).toEqual(['capability', 'feature-column', 'flow', 'similar-wording', 'tech-item']);
  // a card says why in words, shows the anchor with its title, and its rows link to the Rows tab
  await page.reload();
  await expect(page.getByTestId('features-counts')).toBeVisible();
  const first = card(page, 'R-0001');
  await expect(first).toContainText('Same Feature column text');
  await expect(first).toContainText('3 rows at 1.1.1 Enrollment intake');
  await expect(first.getByRole('link', { name: 'R-0001' })).toHaveAttribute('href', `#/p/${key}/register/rows/R-0001`);
  await page.context().close();
});

test('rename and confirm one, then confirm all shown', async ({ browser }) => {
  const page = await open(browser, 'author');
  const first = card(page, 'R-0001');
  await first.getByLabel('Feature name').fill('Single intake queue');
  await first.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(said(page)).toHaveText('Feature F-1.1.1-01 made with 3 rows.');
  await expect(page.getByTestId('features-table')).toContainText('Single intake queue');
  await expect(page.locator('.register-tabs [role="tab"]', { hasText: 'Features' })).toContainText('1');
  // Not a feature hides a card for this session only; the server still offers it
  const second = page.locator('.feat-card').first();
  const hiddenKey = (await second.getAttribute('data-proposal'))!;
  await second.getByRole('button', { name: 'Not a feature' }).click();
  await expect(page.locator(`[data-proposal="${hiddenKey}"]`)).toHaveCount(0);
  expect((await features()).proposals.some((p) => p.key === hiddenKey)).toBe(true);
  const shown = await page.locator('.feat-card').count();
  await page.getByTestId('features-confirm-all').click();
  await expect(said(page)).toContainText(`${shown} features made.`);
  expect((await features()).counts.features).toBe(1 + shown);
  await page.context().close();
});

test('size, wave, owner and sign-off; remove a row and add it back', async ({ browser }) => {
  const page = await open(browser, 'author');
  await openFeature(page, 'F-1.1.1-01');
  const d = page.getByTestId('features-detail');
  await expect(d.getByLabel('T-shirt size')).toHaveValue('');
  await expect(d.getByLabel('T-shirt size').locator('option:checked')).toHaveText('Not sized yet');
  await d.getByLabel('T-shirt size').selectOption('M');
  await d.getByLabel('Priority wave').fill('1');
  await d.getByLabel("Owner (a role or team, not a person's name)").fill('Marisol Okafor');
  await expect(d.getByRole('alert')).toContainText("This reads like a person's name");
  await expect(page.getByTestId('features-save')).toBeDisabled();
  await d.getByLabel("Owner (a role or team, not a person's name)").fill('Enrollment product owner');
  await page.getByTestId('features-save').click();
  await expect(said(page)).toHaveText('Feature F-1.1.1-01 saved.');
  const row = page.getByTestId('features-table').locator('tr', { has: page.locator('[data-feature-open="F-1.1.1-01"]') });
  await expect(row).toContainText('M');
  await expect(row).toContainText('Wave 1');
  await expect(row).toContainText('Enrollment product owner');

  await expect(d.getByText('Sign-off happens on the form. Document Forge only records the state a person sets.')).toBeVisible();
  await d.getByLabel('Sign-off state').selectOption('sent');
  await page.getByTestId('features-signoff-save').click();
  await expect(page.getByTestId('features-signoff-set')).toContainText('Sent for sign-off');
  await expect(page.getByTestId('features-signoff-set')).toContainText('Recorded by an author on');
  await expect(row).toContainText('Sent for sign-off');

  await d.getByRole('button', { name: 'Remove R-0003 from F-1.1.1-01' }).click();
  await expect(said(page)).toContainText('1 row removed. F-1.1.1-01 has 2 rows.');
  await d.getByRole('button', { name: 'Add rows' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add rows to F-1.1.1-01' });
  await dlg.getByLabel('Search by row id or words of the requirement').fill('R-0003');
  await dlg.getByLabel(/R-0003/).check();
  await page.getByTestId('features-add-confirm').click();
  await expect(said(page)).toContainText('1 row added. F-1.1.1-01 has 3 rows.');
  await page.context().close();
});

test('split, merge, delete, and ids are not used again', async ({ browser }) => {
  const page = await open(browser, 'author');
  await openFeature(page, 'F-1.1.1-01');
  const d = page.getByTestId('features-detail');
  await d.getByLabel('Select R-0003 to split').check();
  await d.getByRole('button', { name: 'Split selected rows into a new feature' }).click();
  await page.getByLabel('Name of the new feature').fill('Rejected applications');
  await page.getByTestId('features-split-confirm').click();
  await expect(said(page)).toHaveText('Feature F-1.1.1-02 made from 1 row of F-1.1.1-01.');
  await expect(page.locator('#feat-detail-title')).toBeFocused();

  await d.getByRole('button', { name: 'Merge into...' }).click();
  const dlg = page.getByRole('dialog', { name: 'Merge F-1.1.1-01 with another feature' });
  await dlg.getByLabel('Feature to merge with').selectOption('F-1.1.1-02');
  await page.getByTestId('features-merge-confirm').click();
  await expect(said(page)).toHaveText('Merged into F-1.1.1-01, which now has 3 rows.');
  expect((await features()).features.some((f) => f.id === 'F-1.1.1-02')).toBe(false);

  await page.getByTestId('features-detail').getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('features-delete-confirm').click();
  await expect(said(page)).toContainText('Feature F-1.1.1-01 deleted.');
  await expect(page.locator('[data-feature-open="F-1.1.1-01"]')).toHaveCount(0);
  // the rows come back as a proposal; confirming it gives the next number, not 01 or 02
  await card(page, 'R-0001').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(said(page)).toHaveText('Feature F-1.1.1-03 made with 3 rows.');
  await page.context().close();
});

test('a viewer sees everything with every write control disabled and the reason; a reviewer may record sign-off', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  await expect(page.getByTestId('features-role-note')).toContainText('Your role is viewer. Only an author or an admin can change features.');
  await expect(page.getByTestId('features-confirm-all')).toBeDisabled();
  for (const b of await page.locator('.feat-card').getByRole('button', { name: 'Confirm', exact: true }).all()) await expect(b).toBeDisabled();
  await openFeature(page, 'F-1.1.1-03');
  const d = page.getByTestId('features-detail');
  await expect(page.getByTestId('features-detail-role')).toHaveText('Your role is viewer. Only an author or an admin can change features. You can read everything here.');
  for (const l of ['Name', 'T-shirt size', 'Priority wave', "Owner (a role or team, not a person's name)", 'Sign-off state']) await expect(d.getByLabel(l, { exact: true })).toBeDisabled();
  for (const n of ['Add rows', 'Split selected rows into a new feature', 'Merge into...', 'Delete']) await expect(d.getByRole('button', { name: n, exact: true })).toBeDisabled();
  await expect(d.getByRole('button', { name: /^Remove R-/ }).first()).toBeDisabled();
  await page.context().close();

  const rev = await open(browser, 'reviewer');
  await openFeature(rev, 'F-1.1.1-03');
  const rd = rev.getByTestId('features-detail');
  await expect(rd.getByLabel('Name', { exact: true })).toBeDisabled();
  await rd.getByLabel('Sign-off state').selectOption('signed-off');
  await rev.getByTestId('features-signoff-save').click();
  await expect(rev.getByTestId('features-signoff-set')).toContainText('Recorded by a reviewer on');
  await rev.context().close();
});

test('keyboard only: confirm a proposal, open the feature, size it and save', async ({ browser }) => {
  const page = await open(browser, 'author', { width: 1024, height: 900 });
  const first = page.locator('.feat-card').first();
  const firstRow = (await first.locator('.feat-rowid').first().textContent())!;
  const name = first.getByLabel('Feature name');
  await tabTo(page, name);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Typed by keyboard');
  await page.keyboard.press('Tab');
  await expect(first.getByRole('button', { name: 'Confirm', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(said(page)).toContainText('made with');
  const id = /Feature (F-[\d.]+-\d+) made/.exec((await said(page).textContent())!)![1];
  const f = (await features()).features.find((x) => x.id === id)!;
  expect(f).toMatchObject({ name: 'Typed by keyboard' });
  expect(f.rowIds[0]).toBe(firstRow);
  await tabTo(page, page.locator(`[data-feature-open="${id}"]`));
  await page.keyboard.press('Enter');
  await expect(page.locator('#feat-detail-title')).toBeFocused();
  await tabTo(page, page.getByTestId('features-detail').getByLabel('T-shirt size'));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await tabTo(page, page.getByTestId('features-save'));
  await page.keyboard.press('Enter');
  await expect(said(page)).toHaveText(`Feature ${id} saved.`);
  expect((await features()).features.find((x) => x.id === id)!.size).toBe('S');
  // a dialog keeps the focus inside and gives it back
  await tabTo(page, page.getByTestId('features-detail').getByRole('button', { name: 'Delete' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  // the dialog takes the focus on the next frame: wait for that before tabbing
  await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true); }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('features-detail').getByRole('button', { name: 'Delete' })).toBeFocused();
  await page.context().close();
});
