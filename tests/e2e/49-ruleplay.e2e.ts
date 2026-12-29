// The rule playground (#/p/HEFI/playground) on the sample that 02-pipeline took through every stage: draft the rules,
// confirm them, drag a member across a threshold, land on two requirements that disagree, search for trouble, and look
// on as a viewer who can play and change nothing.
import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { KEY, api, getJson, openScreen, postJson, stateFile } from './helpers.ts';

test.describe.configure({ mode: 'serial' });
test.use({ storageState: stateFile('author'), viewport: { width: 1440, height: 1000 } });
const BASE = `/api/projects/${KEY}/ruleplay`; const EFF = 'coverage-effective-date';
const SHOTS = process.env.FORGE_RULEPLAY_SHOTS;
const slider = (page: Page) => page.locator(`input[type=range][data-field="${EFF}"]`);
const outcome = (page: Page) => page.getByTestId('rp-verdict');
const rule = (page: Page, req: string) => page.locator(`[data-testid=rp-rule][data-rule^="${req}-"]`);
interface View { rules: { id: string; requirementId: string; status: string; scope: string }[]; cases: { conflict: boolean; auto: boolean; pair?: string[]; questionId?: string }[]; counts: { confirmed: number; drafted: number } }
const view = async () => getJson<View>(await api('viewer'), BASE);
/** Drags the thumb with the mouse from where it is to a value. */
async function drag(page: Page, s: Locator, to: number) {
  const b = (await s.boundingBox())!; const r = await s.evaluate((el: HTMLInputElement) => ({ min: +el.min, max: +el.max, v: +el.value })); const x = (v: number) => b.x + 10 + ((v - r.min) / (r.max - r.min)) * (b.width - 20);
  await page.mouse.move(x(r.v), b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(x((r.v + to) / 2), b.y + b.height / 2, { steps: 6 }); await page.mouse.move(x(to), b.y + b.height / 2, { steps: 6 }); await page.mouse.up();
}

test('nothing is drafted until a person asks, and nothing decides until a person confirms', async ({ page }) => {
  await openScreen(page, 'playground');
  await expect(page.getByTestId('rp-honesty')).toHaveText('This tests the rules as the documents state them. It does not test the system itself.');
  await expect(page.getByText('No rules drafted yet')).toBeVisible();
  await page.getByTestId('rp-draft').click();
  await expect(page.getByTestId('rp-count')).toContainText(/0 of \d+ drafted rules about a member confirmed\. Only confirmed rules decide\./);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'none');
  await expect(page.getByTestId('rp-find')).toBeDisabled();
  await drag(page, slider(page), 120);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'none');
  await expect(page.getByTestId('rp-preview')).toContainText('If every proposed rule were confirmed, this would be Reject, by REQ-023');
  await expect(rule(page, 'REQ-023')).toHaveAttribute('data-state', 'would');
  await expect(rule(page, 'REQ-023')).toContainText('Reject when coverage effective date is more than 90 days after the date the file is processed.');
});

test('a confirmed rule decides at once, and the outcome flips as the slider crosses its threshold', async ({ page }) => {
  await openScreen(page, 'playground');
  for (const r of ['REQ-023', 'REQ-061']) { await page.getByRole('button', { name: `Confirm the rule from ${r}` }).click(); await expect(rule(page, r)).toHaveAttribute('data-status', 'confirmed'); }
  await expect(page.getByTestId('rp-count')).toContainText(/2 of \d+/);
  // from "no rule" on the right to rejected, then all the way back to manual review
  await drag(page, slider(page), 130);
  await expect(page.getByTestId('rp-outcome')).toHaveText('Reject');
  await expect(page.getByTestId('rp-decider')).toContainText('REQ-023');
  await drag(page, slider(page), -120);
  await expect(page.getByTestId('rp-outcome')).toHaveText('Route to manual review');
  await expect(page.getByTestId('rp-decider')).toContainText('REQ-061'); await expect(page.getByTestId('rp-decider')).not.toContainText('REQ-023');
  // the exact edge, by keyboard: 90 days is allowed, 91 is not
  const n = page.getByRole('spinbutton', { name: /^Coverage effective date/ }); await n.fill('90'); await expect(outcome(page)).toHaveAttribute('data-outcome', 'none');
  await slider(page).focus(); await page.keyboard.press('ArrowRight');
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'reject'); await expect(slider(page)).toHaveAttribute('aria-valuetext', /91 days after .*Reject/);
  await page.keyboard.press('ArrowLeft'); await expect(outcome(page)).toHaveAttribute('data-outcome', 'none');
  // the outcome is on screen within the frame that follows the move
  const frames = await slider(page).evaluate(async (el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; const seen: string[] = [];
    for (const v of [91, 90, 120, -61, 10]) { set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); seen.push(document.querySelector('[data-testid=rp-verdict]')!.getAttribute('data-outcome')!); }
    return seen;
  });
  expect(frames).toEqual(['reject', 'none', 'reject', 'review', 'none']);
  // the deciding requirement opens the trace
  await n.fill('100'); await page.getByTestId('rp-decider').click();
  await expect(page.locator('[data-trace-id="REQ-023"]').first()).toBeVisible();
});

test('two requirements that disagree turn red together, and the member is saved once', async ({ page }) => {
  await openScreen(page, 'playground');
  await page.getByRole('button', { name: 'Confirm the rule from REQ-062' }).click(); await expect(rule(page, 'REQ-062')).toHaveAttribute('data-status', 'confirmed');
  await page.getByTestId('rp-form').getByRole('radio', { name: /Change/ }).click();
  await expect(page.getByTestId('rp-outcome')).toHaveText('Accept');
  await drag(page, slider(page), 120);
  await expect(page.getByTestId('rp-clash')).toContainText('REQ-023 rejects and REQ-062 accepts the same member when');
  for (const r of ['REQ-023', 'REQ-062']) await expect(rule(page, r)).toHaveAttribute('data-state', 'clash');
  await expect(page.getByTestId('rp-decider')).toHaveCount(2);
  await expect(page.getByTestId('rp-clash-saved')).toHaveText('This member is saved as a conflict case.');
  await drag(page, slider(page), 150); await drag(page, slider(page), 20); await drag(page, slider(page), 140);
  await expect(page.getByTestId('rp-clash')).toBeVisible(); await page.waitForTimeout(1200);
  const cases = (await view()).cases; expect(cases).toHaveLength(1); expect(cases[0]).toMatchObject({ conflict: true, auto: true });
  // it comes back from the tray, and becomes a question at the quality gate
  await page.getByRole('button', { name: 'Start again' }).click(); await expect(page.getByTestId('rp-clash')).toHaveCount(0);
  await page.getByRole('tab', { name: /Saved members/ }).click();
  await page.getByTestId('rp-case').getByRole('button', { name: 'Put in the form' }).click();
  await expect(page.getByTestId('rp-clash')).toBeVisible();
  await page.getByRole('button', { name: 'Raise at the quality gate' }).click();
  await expect(page.getByTestId('rp-case')).toContainText(/Raised as Q-\d+/);
  const id = (await view()).cases[0].questionId!;
  const q = await getJson<{ data: { question: string } }>(await api('viewer'), `/api/projects/${KEY}/nodes/${id}`).catch(() => undefined);
  if (q?.data) expect(q.data.question).toContain('Which one applies?');
});

test('find trouble searches the confirmed rules and drops what it finds into the form', async ({ page }) => {
  await openScreen(page, 'playground');
  await page.getByTestId('rp-find').click();
  await expect(page.getByTestId('rp-tried')).toContainText(/Tried [\d,]+ made-up members/);
  const hit = page.getByTestId('rp-found-clash'); await expect(hit).toHaveCount(1); await expect(hit).toContainText('REQ-023 rejects and REQ-062 accepts');
  await expect(page.getByTestId('rp-found-gap').first()).toBeVisible();
  await expect(page.getByTestId('rp-clash')).toHaveCount(0);
  await hit.click();
  await expect(slider(page)).toHaveValue('91'); await expect(page.getByTestId('rp-form').getByRole('radio', { name: /Change/ })).toBeChecked();
  await expect(page.getByTestId('rp-clash')).toBeVisible();
});

test('a rule can be edited, and an edited rule waits for a person again', async ({ page }) => {
  await openScreen(page, 'playground');
  await page.getByRole('button', { name: 'Edit the rule from REQ-061' }).click();
  await page.getByRole('spinbutton', { name: /days/ }).last().fill('30');
  await expect(page.getByTestId('rp-edit-sentence')).toContainText('more than 30 days before');
  await page.getByRole('button', { name: 'Save as a proposal' }).click();
  await expect(rule(page, 'REQ-061')).toHaveAttribute('data-status', 'proposed'); await expect(rule(page, 'REQ-061')).toContainText('Edited by a person');
  await page.getByTestId('rp-draft').click(); await expect(rule(page, 'REQ-061')).toContainText('more than 30 days before');
});

test('a viewer plays with everything and changes nothing; a reviewer can only confirm', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: stateFile('viewer'), reducedMotion: 'reduce', viewport: { width: 1440, height: 1000 } }); const page = await ctx.newPage();
  const writes: string[] = []; page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/ruleplay') && !r.url().endsWith('/find-trouble')) writes.push(r.url()); });
  const before = JSON.stringify((await view()).cases);
  await openScreen(page, 'playground');
  await expect(page.getByRole('button', { name: /^(Confirm|Edit|Dismiss|Reopen) the rule/ })).toHaveCount(0);
  await expect(page.getByTestId('rp-draft')).toBeDisabled(); await expect(page.getByTestId('rp-save')).toBeDisabled();
  await page.getByTestId('rp-find').click(); await page.getByTestId('rp-found-clash').click();
  await expect(slider(page)).toHaveValue('91'); await expect(page.getByTestId('rp-clash')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect | null)?.target?.closest('.rp')).length)).toBe(0);
  await page.waitForTimeout(1200); expect(writes).toEqual([]); expect(JSON.stringify((await view()).cases)).toBe(before);
  await ctx.close();
  const id = (await view()).rules.find((r) => r.requirementId === 'REQ-024')!.id;
  expect((await (await api('viewer')).patch(`${BASE}/rules/${id}`, { data: { action: 'confirm' } })).status()).toBe(403);
  const rc = await browser.newContext({ storageState: stateFile('reviewer') }); const rp = await rc.newPage(); await openScreen(rp, 'playground');
  await expect(rp.getByRole('button', { name: /^(Edit|Dismiss|Reopen) the rule/ })).toHaveCount(0);
  await rp.getByRole('button', { name: 'Confirm the rule from REQ-024' }).click(); await expect(rule(rp, 'REQ-024')).toHaveAttribute('data-status', 'confirmed');
  await rc.close();
});

test('screenshots', async ({ browser }) => {
  test.skip(!SHOTS, 'set FORGE_RULEPLAY_SHOTS to a folder to take them'); mkdirSync(SHOTS!, { recursive: true });
  const admin = await api('admin'); const v = await view();
  const r61 = v.rules.find((r) => r.requirementId === 'REQ-061')!; // back to what the document says
  expect((await admin.patch(`${BASE}/rules/${r61.id}`, { data: { action: 'edit', outcome: 'review', when: [{ field: 'maintenance-type-code', op: '=', value: 'addition' }, { field: EFF, op: '<', value: -60 }] } })).ok()).toBeTruthy();
  for (const r of v.rules) if (r.scope === 'member' && r.status === 'proposed') expect((await admin.patch(`${BASE}/rules/${r.id}`, { data: { action: 'confirm' } })).ok()).toBeTruthy();
  await postJson(admin, `${BASE}/find-trouble`);
  for (const [theme, name] of [['dark', ''], ['light', '-light']] as const) {
    const ctx = await browser.newContext({ storageState: stateFile('author'), deviceScaleFactor: 2, viewport: { width: 1440, height: 1000 }, colorScheme: theme }); await ctx.addInitScript((t) => localStorage.setItem('forge.theme', t), theme); const page = await ctx.newPage(); await openScreen(page, 'playground');
    await expect(page.getByTestId('rp-form')).toBeVisible(); await page.waitForTimeout(600); await page.screenshot({ path: `${SHOTS}/1-accept${name}.png` });
    await page.getByTestId('rp-form').getByRole('radio', { name: /Change/ }).click(); await drag(page, slider(page), 120); await expect(page.getByTestId('rp-clash')).toBeVisible(); await page.waitForTimeout(1200); await page.screenshot({ path: `${SHOTS}/2-conflict${name}.png` });
    await page.getByTestId('rp-find').click(); await expect(page.getByTestId('rp-trouble')).toBeVisible(); await page.waitForTimeout(800); await page.screenshot({ path: `${SHOTS}/3-find-trouble${name}.png` });
    await page.setViewportSize({ width: 820, height: 1000 }); await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/4-narrow${name}.png` });
    await ctx.close();
  }
});
