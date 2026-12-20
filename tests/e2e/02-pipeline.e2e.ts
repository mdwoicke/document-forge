// Load the sample through the UI and take it through every model stage to a full package, approving each
// gate. The quality gate must refuse to approve while a blocking question is open, and accept once each
// one is answered or accepted as an assumption.
import { test, expect, type Page } from '@playwright/test';
import { KEY, api, getJson, postJson, gateApprove, openScreen, stageState, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin') });
test.describe.configure({ mode: 'serial' });

async function draftAndApprove(page: Page, screen: string, draftLabel: string) {
  await openScreen(page, screen);
  await page.getByRole('button', { name: draftLabel, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Re-run' })).toBeVisible({ timeout: 60_000 });
  await expect(gateApprove(page)).toBeEnabled();
  await gateApprove(page).click();
  await expect(page.locator('.gate.approved')).toBeVisible();
}

test('load the sample project and confirm what was read', async ({ page }) => {
  await page.goto('/#/projects');
  await page.getByRole('button', { name: 'Load the sample project' }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}`));
  await expect(page.getByRole('heading', { name: 'What I read' })).toBeVisible();
  const ctx = await api('viewer');
  const run = await getJson(ctx, '/api/system');
  expect(JSON.stringify(run.providers.find((p: { active: boolean }) => p.active))).toMatch(/mock/i);
  await expect(page.locator('.doc-card, .card').filter({ hasText: 'BRD-Eligibility-File-Intake-v1.docx' }).first()).toBeVisible();
  await gateApprove(page).click();
  await expect.poll(() => stageState(ctx, 'intake')).toBe('approved');
});

test('understand: requirements are drafted and approved', async ({ page }) => {
  await draftAndApprove(page, 'understand', 'Draft requirements');
  const ctx = await api('viewer');
  const reqs = await getJson<unknown[]>(ctx, `/api/projects/${KEY}/nodes?kind=requirement`);
  expect(reqs.length).toBeGreaterThan(20);
});

test('quality gate blocks until every blocking question is answered or accepted', async ({ page }) => {
  await openScreen(page, 'quality');
  await page.getByRole('button', { name: 'Draft quality checks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Re-run' })).toBeVisible({ timeout: 60_000 });
  // Two blocking questions of our own, so the check does not depend on what the rules happen to find.
  const author = await api('author');
  for (const [title, to] of [['Retention period', 'Data Owner'], ['Late file cut-off', 'Enrollment Operations Lead']]) {
    await postJson(author, `/api/projects/${KEY}/nodes`, { kind: 'question', title, stage: 'quality', data: { question: `What is the ${title.toLowerCase()}?`, addressedTo: to, why: 'The BRD does not say.', blocking: true } });
  }
  await page.reload();
  await expect(gateApprove(page)).toBeDisabled();
  await expect(page.locator('.gate .why')).toContainText(/blocking question/);

  await page.getByRole('tab', { name: /Open questions/ }).click();
  const openBlocking = page.locator('li.question.open').filter({ has: page.locator('.tag', { hasText: /^blocking$/ }) });
  // Answer the first by typing, accept the rest as assumptions one by one, each with what is assumed.
  await expect(openBlocking.first()).toBeVisible();
  const before = await openBlocking.count();
  expect(before).toBeGreaterThanOrEqual(2);
  const first = openBlocking.first();
  await first.locator('textarea').fill('Seven years, as for every other enrollment record.');
  await first.getByRole('button', { name: 'Save answer' }).click();
  await expect(page.getByRole('status').getByText(/Answer to Q-\d+ saved/).first()).toBeVisible();
  await expect(openBlocking).toHaveCount(before - 1);
  for (let n = await openBlocking.count(); n > 0; n--) {
    // accepting needs a short statement of what is assumed
    await openBlocking.first().locator('textarea').fill('The figure stated in the BRD, until the named role confirms.');
    await openBlocking.first().getByRole('button', { name: 'Accept as assumption' }).click();
    await expect(openBlocking).toHaveCount(n - 1);
  }
  await expect(openBlocking).toHaveCount(0);
  await expect(page.locator('li.question').filter({ hasText: 'accepted as an assumption' }).first()).toBeVisible();
  await expect(gateApprove(page)).toBeEnabled();
  await gateApprove(page).click();
  await expect.poll(() => stageState(author, 'quality')).toBe('approved');
});

test('design, backlog and tests are drafted and approved', async ({ page }) => {
  await draftAndApprove(page, 'design', 'Draft design items');
  await draftAndApprove(page, 'backlog', 'Draft stories');
  await draftAndApprove(page, 'tests', 'Draft test cases');
});

test('documents: the 31-document library and the whole package', async ({ page }) => {
  await openScreen(page, 'documents');
  await page.getByRole('button', { name: 'Draft specification sections', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Re-run' })).toBeVisible({ timeout: 60_000 });
  await expect(gateApprove(page)).toBeEnabled();
  await gateApprove(page).click();
  const ctx = await api('viewer');
  await expect.poll(() => stageState(ctx, 'documents')).toBe('approved');
  const docs = await getJson<unknown[]>(ctx, `/api/projects/${KEY}/documents`);
  expect(docs).toHaveLength(31);

  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the whole package (.zip)' }).click();
  const file = await dl;
  const path = await file.path();
  const { readFileSync, statSync } = await import('node:fs');
  expect(statSync(path).size).toBeGreaterThan(20_000);
  expect(readFileSync(path).subarray(0, 2).toString()).toBe('PK');
});

test('plan: sprints are laid out and can be replanned', async ({ page }) => {
  await openScreen(page, 'plan');
  await expect(page.locator('.sprint, [class*="sprint"]').filter({ hasText: 'Sprint 1' }).first()).toBeVisible();
  const ctx = await api('author');
  const plan = await postJson(ctx, `/api/projects/${KEY}/plan/replan`, {});
  expect(plan.totals.placed).toBeGreaterThan(0);
  expect(plan.sprints.length).toBeGreaterThan(1);
});
