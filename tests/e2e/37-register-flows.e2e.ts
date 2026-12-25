// Register > Flows on a new register project of its own (no 02-pipeline needed): the synthetic flow files uploaded
// through the tab, their matches and tech-dev callouts with the assumed rule stated, a feature made from one callout and
// another callout linked to it, the coverage changing, the coverage Excel downloaded (formula-like callout text kept as
// text), the feature form preview showing the callouts, a viewer who sees every write control disabled with the reason,
// one keyboard-only pass (unlink and link again), and a person matching a file, setting the marker and removing a file.
import { test, expect, type Browser, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { FLOW_FILE_NAMES, FLOW_FILE_PATHS, api, registerProject, registerUrl, signInAs, type Role } from './register-helpers.ts';

test.describe.configure({ mode: 'serial' });

let key = '';
const CRED = 'F-2.1.1-01';

async function open(browser: Browser, role: Role, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const page = await (await browser.newContext({ viewport, acceptDownloads: true })).newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'flows'));
  await expect(page.getByTestId('flows-counts')).toBeVisible();
  return page;
}
const said = (page: Page) => page.getByTestId('flows-said');
const row = (page: Page, ref: string, n = 0) => page.locator(`tr[data-ref="${ref}"]`).nth(n);
/** Presses Tab until the locator has the focus. */
async function tabTo(page: Page, target: Locator, max = 300) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('the keyboard never reached the control');
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Flows e2e', corrected: true });
  const c = await api('author');
  const s = await (await c.get(`/api/projects/${key}/register`)).json();
  const r = await c.post(`/api/projects/${key}/register/rows/normalise-solution`, { data: { rev: s.rev } });
  expect(r.ok()).toBeTruthy();
  await c.dispose();
});

test('upload the synthetic flow files: matches, callouts, the assumed rule and the sentence', async ({ browser }) => {
  const page = await open(browser, 'author');
  await expect(page.getByTestId('flows-assumed')).toContainText('Until the team\'s real flow files arrive');
  await expect(page.getByTestId('flows-sentence')).toHaveText(/^No flow file is uploaded yet\./);
  await page.getByTestId('flows-upload-input').setInputFiles(FLOW_FILE_NAMES.map((n) => FLOW_FILE_PATHS[n]));
  await expect(said(page)).toContainText('whiteboard-sketch.drawio read: 1 tech-dev callout found');
  await expect(said(page)).toContainText('FL-04-credentialing.drawio read: 4 tech-dev callouts found on 2 pages. Matched to FL-04 Provider credentialing by its Flow Inventory link.');
  await expect(page.getByTestId('flows-sentence')).toHaveText(/^4 flow files hold 11 tech-dev callouts: 0 linked to a feature, 11 with no feature\./);
  await expect(page.locator('tr[data-file]')).toHaveCount(4);
  await expect(page.locator('tr[data-file="FF-004"]')).toContainText('Not matched');
  await expect(page.locator('tr[data-callout]')).toHaveCount(11);
  await expect(row(page, 'TD-030')).toContainText('=SUM(A1:A9) tech-dev TD-030 store each verification letter');
  await expect(row(page, 'TD-030')).toContainText('page Verification');
  await expect(row(page, '')).toContainText('No reference');
  await expect(row(page, 'TD-021', 0)).toContainText('Used twice in this file');
  await expect(page.locator('tr[data-flow="2"]')).toContainText('No file');
  await page.context().close();
});

test('make a feature from one callout, link another to it, and the coverage changes', async ({ browser }) => {
  const page = await open(browser, 'author');
  const fl04 = page.locator('tr[data-flow="4"]');
  await expect(fl04.locator('td').nth(2)).toHaveText('4');
  const td021 = row(page, 'TD-021', 0);
  await td021.getByRole('button', { name: 'Make a feature' }).click();
  const panel = page.getByTestId('flows-make-panel');
  await expect(page.getByTestId('flows-make-name')).toBeFocused();
  await expect(page.getByTestId('flows-make-name')).toHaveValue('tech-dev TD-021 warn 90 days before a licence expires');
  await page.getByTestId('flows-make-name').fill('Licence expiry warnings');
  await panel.getByTestId('flows-row-R-0020').check();
  await panel.getByTestId('flows-row-R-0021').check();
  await page.getByTestId('flows-make-confirm').click();
  await expect(said(page)).toHaveText(`Feature ${CRED} made with 2 rows and linked to callout TD-021.`);
  await expect(row(page, 'TD-021', 0)).toHaveAttribute('data-state', 'linked');
  await expect(row(page, 'TD-021', 0)).toContainText('Licence expiry warnings');

  const td020 = row(page, 'TD-020');
  await td020.getByLabel('Feature for TD-020').selectOption(CRED);
  await td020.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(said(page)).toHaveText(`TD-020 is linked to ${CRED}.`);
  await expect(fl04.locator('td').nth(2)).toHaveText('2');
  await expect(fl04.locator('td').nth(3)).toContainText('None');
  await expect(page.getByTestId('flows-sentence')).toHaveText(/2 linked to a feature, 9 with no feature/);
  await page.context().close();
});

test('download the coverage: every callout, formula-like text kept as text', async ({ browser }) => {
  const page = await open(browser, 'reviewer');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('flows-coverage-download').click()]);
  expect(dl.suggestedFilename()).toMatch(new RegExp(`^${key}-flow-coverage-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync((await dl.path())!) as unknown as ArrayBuffer);
  expect(wb.worksheets.map((w) => w.name)).toEqual(['Coverage', 'Callouts', 'Gaps', 'How to read this']);
  const texts: unknown[] = [];
  wb.getWorksheet('Callouts')!.eachRow((r) => texts.push(r.getCell(5).value));
  expect(texts).toHaveLength(12);
  expect(texts).toContain("'=SUM(A1:A9) tech-dev TD-030 store each verification letter");
  const states: unknown[] = [];
  wb.getWorksheet('Callouts')!.eachRow((r) => states.push(r.getCell(8).value));
  expect(states.filter((s) => s === 'Linked')).toHaveLength(2);
  await page.context().close();
});

test('the feature form preview shows the linked callouts and names the flow file', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await signInAs(page, 'author');
  await page.goto(registerUrl(key, 'forms'));
  await page.locator(`tr[data-feature="${CRED}"]`).getByRole('button', { name: `Preview the form of ${CRED}` }).click();
  const callouts = page.getByTestId('forms-preview').getByTestId('forms-preview-callouts');
  await expect(callouts).toContainText('Flow file for FL-04 Provider credentialing: FL-04-credentialing.drawio');
  await expect(callouts).toContainText('Tech-dev callouts this feature covers');
  await expect(callouts.locator('tr[data-callout="TD-020"]')).toContainText('tech-dev TD-020 track licence number, state and expiry');
  await expect(callouts.locator('tr[data-callout="TD-021"]')).toContainText('warn 90 days before a licence expires');
  await page.context().close();
});

test('a viewer reads everything and sees every write control disabled with the reason', async ({ browser }) => {
  const page = await open(browser, 'viewer', { width: 1024, height: 900 });
  await expect(page.getByTestId('flows-role-note')).toContainText('Your role is viewer. Only an author or an admin can upload flow files');
  const upload = page.getByTestId('flows-upload');
  await expect(upload).toBeDisabled();
  await expect(page.locator('.tip-host').filter({ has: upload })).toContainText('Only an author or an admin');
  await expect(page.getByTestId('flows-match-FF-001')).toBeDisabled();
  await expect(page.getByTestId('flows-marker-input')).toBeDisabled();
  await expect(page.getByTestId('flows-marker-save')).toBeDisabled();
  await expect(page.getByTestId('flows-remove-FF-001')).toBeDisabled();
  for (const b of await page.locator('tr[data-callout] button').all()) await expect(b).toBeDisabled();
  for (const s of await page.locator('tr[data-callout] select').all()) await expect(s).toBeDisabled();
  await expect(page.getByTestId('flows-coverage-download')).toHaveAttribute('href', /coverage\.xlsx$/);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(1024);
  const c = await api('viewer');
  const r = await c.put(`/api/projects/${key}/register/flows/marker`, { data: { marker: 'x y', rev: 0 } });
  expect(r.status()).toBe(403);
  await c.dispose();
  await page.context().close();
});

test('keyboard only: unlink a callout and link it again', async ({ browser }) => {
  const page = await open(browser, 'author', { width: 1024, height: 900 });
  const unlink = page.getByTestId(`flows-unlink-${await row(page, 'TD-020').getAttribute('data-callout')}`);
  await tabTo(page, unlink);
  await page.keyboard.press('Enter');
  await expect(said(page)).toHaveText(`The link of TD-020 to ${CRED} is removed.`);
  const id = (await row(page, 'TD-020').getAttribute('data-callout'))!;
  const pick = page.getByTestId(`flows-pick-${id}`);
  await tabTo(page, pick);
  await page.keyboard.press('ArrowDown');
  await expect(pick).toHaveValue(CRED);
  await page.keyboard.press('Tab');
  await expect(page.getByTestId(`flows-link-${id}`)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(said(page)).toHaveText(`TD-020 is linked to ${CRED}.`);
  await expect(row(page, 'TD-020')).toHaveAttribute('data-state', 'linked');
  await page.context().close();
});

test('match a file to a flow, save and clear the marker with the links kept, and remove a file', async ({ browser }) => {
  const page = await open(browser, 'author');
  const sketch = page.locator('tr[data-file="FF-004"]');
  await expect(sketch).toContainText('whiteboard-sketch.drawio');
  await sketch.getByLabel('Flow of whiteboard-sketch.drawio').selectOption({ label: 'FL-02 Eligibility verification nightly' });
  await expect(said(page)).toHaveText('FL-02 Eligibility verification nightly is now the flow of this file.');
  await expect(sketch).toContainText('chosen by a person');
  await expect(page.locator('tr[data-flow="2"]')).not.toContainText('No file');

  await page.getByTestId('flows-marker-input').fill('tech dev');
  await page.getByTestId('flows-marker-save').click();
  await expect(said(page)).toContainText('Marker saved. 4 files read again: 11 callouts found, 2 links to a feature kept.');
  await expect(page.getByTestId('flows-assumed')).toContainText('(saved by the team)');
  await page.getByTestId('flows-marker-input').fill('');
  await page.getByTestId('flows-marker-save').click();
  await expect(said(page)).toContainText('Marker put back to the default, tech-dev.');
  await expect(row(page, 'TD-021', 0)).toHaveAttribute('data-state', 'linked');

  await page.getByTestId('flows-remove-FF-004').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Its 1 callout goes with it.');
  await dialog.getByTestId('flows-remove-confirm').click();
  await expect(said(page)).toHaveText('Flow file removed with 1 callout.');
  await expect(page.locator('tr[data-file]')).toHaveCount(3);
  await expect(page.locator('tr[data-callout]')).toHaveCount(10);
  await page.context().close();
});
