// Register > Plan on a new register project with sized features (the synthetic workbook of
// test-docs/04-requirements-register): starting numbers shown as not saved, saving capacity and point ranges, a wave
// per capability and day one per feature (kept in step with the Features tab), the gap sentence, each what-if tried,
// one cancelled, one dropped by leaving the tab, two confirmed (each writing only its one setting), deferred features
// listed apart, a viewer who sees every write control disabled, and one keyboard-only pass. Needs no other spec.
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { api, registerProject, registerUrl, signInAs, type Role } from './register-helpers.ts';
import type { PlanPage } from '../../shared/reqregister-plan.ts';

test.describe.configure({ mode: 'serial' });

let key = '';
let unsized = '';
const plan = async (): Promise<PlanPage> => {
  const c = await api('viewer');
  const r = await c.get(`/api/projects/${key}/register/plan`);
  expect(r.ok()).toBeTruthy();
  const out = await r.json() as PlanPage;
  await c.dispose();
  return out;
};

async function open(browser: Browser, role: Role, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'plan'));
  await expect(page.getByTestId('plan-gap')).toBeVisible();
  return page;
}
const said = (page: Page) => page.getByTestId('plan-said');
async function tabTo(page: Page, target: Locator, max = 400) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('the keyboard never reached the control');
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Dental plan e2e' });
  const c = await api('author');
  const s = await (await c.get(`/api/projects/${key}/register`)).json();
  expect((await c.post(`/api/projects/${key}/register/rows/normalise-solution`, { data: { rev: s.rev } })).ok()).toBeTruthy();
  const f = await (await c.get(`/api/projects/${key}/register/features`)).json();
  expect((await c.post(`/api/projects/${key}/register/features/confirm-all`, { data: { keys: f.proposals.map((p: any) => p.key) } })).ok()).toBeTruthy();
  const feats = (await (await c.get(`/api/projects/${key}/register/features`)).json()).features as { id: string; rev: number }[];
  const sizes = ['L', 'M', 'XL', 'S', 'M', 'L', 'XS', 'XL', 'M'];
  unsized = feats[2].id;
  for (const [i, x] of feats.entries()) {
    if (i === 2) continue;
    expect((await c.patch(`/api/projects/${key}/register/features/${x.id}`, { data: { size: sizes[i % sizes.length], rev: x.rev } })).ok()).toBeTruthy();
  }
  await c.dispose();
});

test('starting numbers are shown as not saved, then the team saves capacity and point ranges', async ({ browser }) => {
  const page = await open(browser, 'author');
  await expect(page.getByText('It is a forecast, not a commitment.')).toBeVisible();
  await expect(page.getByTestId('plan-settings-defaults')).toContainText("Not saved yet: these are starting numbers, not the team's.");
  await expect(page.getByTestId('plan-sizing-defaults')).toContainText('Not saved: XS, S, M, L, XL.');
  await expect(page.getByTestId('plan-waves-defaults')).toContainText('default, not saved');
  await expect(page.getByTestId('plan-gap')).toContainText('Still starting numbers, not saved yet: point ranges for XS, S, M, L and XL, first sprint start, sprint length, target date, developers and points per developer per sprint.');
  // a feature with no size is never counted, and the sentence says how many are left out
  await expect(page.getByTestId('plan-gap')).toContainText('1 feature has no size and is left out of the demand.');
  await expect(page.getByTestId('plan-notsized')).toContainText(unsized);
  // the help says what demand, capacity, the range and the what-ifs are
  await page.getByText('How to read this plan').click();
  await expect(page.getByTestId('plan-help')).toContainText('The range runs from the low numbers');

  // capacity: dates and numbers the team chose
  await page.getByTestId('plan-cap-firstSprintStart').fill('2027-01-04');
  await page.getByTestId('plan-cap-sprintWeeks').fill('2');
  await page.getByTestId('plan-cap-targetDate').fill('2027-03-26');
  await page.getByTestId('plan-cap-developers').fill('0');
  await expect(page.getByTestId('plan-settings')).toContainText('With no developers there is no capacity.');
  await expect(page.getByTestId('plan-settings-save')).toBeDisabled();
  await page.getByTestId('plan-cap-developers').fill('2');
  await page.getByTestId('plan-cap-pointsPerDeveloper').fill('5');
  await page.getByTestId('plan-settings-save').click();
  await expect(said(page)).toHaveText('Saved: first sprint start 2027-01-04, sprint length 2, target date 2027-03-26, developers 2, points per developer per sprint 5.');
  await expect(page.getByTestId('plan-settings-defaults')).toHaveCount(0);
  // point ranges: a low above its high is refused on screen, then saved
  await page.getByTestId('plan-size-M-low').fill('9');
  await expect(page.getByTestId('plan-sizing')).toContainText('For M the low number (9) is above the high number (5).');
  await page.getByTestId('plan-size-M-low').fill('3');
  await page.getByTestId('plan-size-M-high').fill('6');
  await page.getByTestId('plan-sizing-save').click();
  await expect(said(page)).toHaveText('Point ranges saved for XS, S, M, L, XL.');
  await expect(page.getByTestId('plan-sizing-defaults')).toHaveCount(0);
  const p = await plan();
  expect(p.capacity.defaults).toEqual([]);
  expect(p.sizing.value.M).toEqual({ low: 3, high: 6 });
  await expect(page.getByTestId('plan-gap')).toContainText('Every number in this plan is one the team saved.');
  await expect(page.getByTestId('plan-gap')).toContainText('Capacity by the target date (Fri 26 Mar 2027): 58 points over 6 sprints.');
  await expect(page.getByTestId('plan-outcome')).toHaveText('Does not fit');
  // the sprint table names the days off and marks the target in words
  const sprints = page.getByTestId('plan-sprints');
  await expect(sprints.locator('tr[data-sprint="2"]')).toContainText('Martin Luther King Jr. Day (Mon 18 Jan)');
  await expect(sprints.locator('tr[data-sprint="6"]')).toContainText('Last sprint by the target date');
  await page.context().close();
});

test('a wave per capability and day one per feature; the Features tab sees the same wave', async ({ browser }) => {
  const page = await open(browser, 'author');
  let p = await plan();
  const claims = p.features.find((f) => f.anchor.startsWith('3.') && f.size)!;
  await page.getByTestId('plan-wave-3').fill('1');
  await page.getByTestId('plan-waves-save').click();
  await expect(said(page)).toHaveText('Waves saved for 1 capability.');
  await expect(page.locator(`[data-feature="${claims.id}"]`).first()).toContainText('from 3 Claims and Reporting, saved by the team');
  // day one: two features can wait; one feature gets its own wave
  p = await plan();
  const [a, b] = p.features.filter((f) => f.size && f.id !== claims.id).slice(-2);
  for (const f of [a, b]) {
    const row = page.getByTestId('plan-planned').locator(`[data-feature="${f.id}"]`);
    await row.getByTestId(`plan-dayone-${f.id}`).selectOption('no');
    await row.getByTestId(`plan-fsave-${f.id}`).click();
    await expect(said(page)).toHaveText(`Feature ${f.id} saved.`);
  }
  const own = page.getByTestId('plan-planned').locator(`[data-feature="${claims.id}"]`);
  await own.getByTestId(`plan-fwave-${claims.id}`).fill('7');
  await own.getByTestId(`plan-fsave-${claims.id}`).click();
  await expect(said(page)).toHaveText(`Feature ${claims.id} saved.`);
  const c = await api('viewer');
  const viaFeatures = (await (await c.get(`/api/projects/${key}/register/features`)).json()).features;
  await c.dispose();
  expect(viaFeatures.find((f: any) => f.id === claims.id)).toMatchObject({ wave: 7 });
  expect(viaFeatures.find((f: any) => f.id === a.id)).toMatchObject({ dayOne: false });
  await expect(page.getByTestId('plan-planned').locator(`[data-feature="${claims.id}"]`)).toContainText('set on the feature');
  // the same wave set on Features shows here
  await page.goto(registerUrl(key, 'features'));
  await page.locator(`[data-feature-open="${claims.id}"]`).click();
  await page.getByTestId('features-detail').getByLabel('Priority wave').fill('8');
  await page.getByTestId('features-save').click();
  await expect(page.getByTestId('features-said')).toHaveText(`Feature ${claims.id} saved.`);
  await page.goto(registerUrl(key, 'plan'));
  await expect(page.getByTestId(`plan-fwave-${claims.id}`)).toHaveValue('8');
  await page.context().close();
});

test('the what-ifs: try each, cancel one, leave the tab on one, confirm two; deferred features listed apart', async ({ browser }) => {
  const page = await open(browser, 'author');
  const before = await plan();
  // add a developer, then cancel: nothing written
  await page.getByTestId('plan-whatif-developers').click();
  const panel = page.getByTestId('plan-whatif-panel');
  await expect(panel).toContainText('Trying a what-if: not saved.');
  await expect(panel).toContainText('With 3 developers instead of 2.');
  await expect(page.getByTestId('plan-compare')).toContainText('Capacity by the target date');
  await page.getByTestId('plan-whatif-cancel').click();
  await expect(panel).toHaveCount(0);
  await expect(said(page)).toHaveText('What-if cancelled. Nothing was saved.');
  expect((await plan()).rev).toBe(before.rev);
  // move the date, then leave the tab: the what-if is dropped
  await page.getByTestId('plan-whatif-date').click();
  await expect(panel).toContainText('The earliest sprint end at which the work fits');
  await page.locator('#register-tab-features').click();
  await expect(page.getByTestId('register-features')).toBeVisible();
  await page.locator('#register-tab-plan').click();
  await expect(page.getByTestId('plan-gap')).toBeVisible();
  await expect(page.getByTestId('plan-whatif-panel')).toHaveCount(0);
  expect((await plan()).rev).toBe(before.rev);
  // defer, confirm: only the flag is written
  await page.getByTestId('plan-whatif-defer').click();
  await expect(panel).toContainText('Leave out the 2 features marked "No, can wait" for day one');
  await page.getByTestId('plan-whatif-confirm').click();
  await expect(said(page)).toHaveText('Saved: defer features not needed on day one on.');
  let p = await plan();
  expect(p.capacity.value).toMatchObject({ deferNotDayOne: true, developers: 2, targetDate: '2027-03-26' });
  await expect(page.getByTestId('plan-deferred')).toContainText('Deferred: not needed on day one');
  await expect(page.getByTestId('plan-deferred').locator('tbody tr')).toHaveCount(2);
  await expect(page.getByTestId('plan-gap')).toContainText('with 2 features not needed on day one deferred and left out');
  await expect(page.getByTestId('plan-whatif-defer')).toHaveText('Bring deferred features back');
  // add two developers, confirm: only developers is written
  await page.getByTestId('plan-whatif-developers').click();
  await page.getByTestId('plan-extra').fill('2');
  await expect(panel).toContainText('With 4 developers instead of 2.');
  await page.getByTestId('plan-whatif-confirm').click();
  await expect(said(page)).toHaveText('Saved: developers 4.');
  p = await plan();
  expect(p.capacity.value).toMatchObject({ developers: 4, targetDate: '2027-03-26', pointsPerDeveloper: 5, deferNotDayOne: true });
  // move the date is offered with the earliest sprint end that fits
  await page.getByTestId('plan-whatif-date').click();
  await expect(page.getByTestId('plan-compare')).toContainText('Target date');
  await page.getByTestId('plan-whatif-cancel').click();
  await page.context().close();
});

for (const role of ['viewer', 'reviewer'] as const) test(`a ${role} reads everything, may try a what-if, and sees every write control disabled with the reason`, async ({ browser }) => {
  const page = await open(browser, role);
  await expect(page.getByTestId('plan-role-note')).toHaveText(`Your role is ${role}. Only an author or an admin can save the plan's numbers. You can still try the what-ifs.`);
  for (const id of ['plan-cap-firstSprintStart', 'plan-cap-developers', 'plan-size-M-low', 'plan-wave-1']) await expect(page.getByTestId(id)).toBeDisabled();
  for (const id of ['plan-settings-save', 'plan-sizing-save', 'plan-waves-save', 'plan-waves-keep']) await expect(page.getByTestId(id)).toBeDisabled();
  const first = page.getByTestId('plan-planned').locator('tbody tr').first();
  await expect(first.locator('select')).toBeDisabled();
  await expect(first.getByRole('button', { name: /^Save wave and day one/ })).toBeDisabled();
  await page.getByTestId('plan-whatif-developers').click();
  await expect(page.getByTestId('plan-whatif-panel')).toBeVisible();
  await expect(page.getByTestId('plan-whatif-confirm')).toBeDisabled();
  await page.context().close();
});

test('keyboard only: try adding a developer and confirm it, then set day one and save', async ({ browser }) => {
  const page = await open(browser, 'author', { width: 1024, height: 900 });
  const before = (await plan()).capacity.value.developers;
  await tabTo(page, page.getByTestId('plan-whatif-developers'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('plan-whatif-panel')).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'One developer more' }));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('plan-whatif-panel')).toContainText(`With ${before + 2} developers instead of ${before}.`);
  await tabTo(page, page.getByTestId('plan-whatif-confirm'));
  await page.keyboard.press('Enter');
  await expect(said(page)).toHaveText(`Saved: developers ${before + 2}.`);
  const p = await plan();
  const f = p.features.find((x) => x.size && x.dayOne === null)!;
  const sel = page.getByTestId(`plan-dayone-${f.id}`);
  await tabTo(page, sel);
  await sel.press('ArrowDown');
  await tabTo(page, page.getByTestId(`plan-fsave-${f.id}`));
  await page.keyboard.press('Enter');
  await expect(said(page)).toHaveText(`Feature ${f.id} saved.`);
  expect((await plan()).features.find((x) => x.id === f.id)!.dayOne).toBe(true);
  await page.context().close();
});
