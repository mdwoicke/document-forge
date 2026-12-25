// Register > Feature forms on a new register project of its own (no 02-pipeline needed): the assumed outline note, a
// preview with the multi-line requirement intact, a Word file downloaded and opened (requirement text and sign-off
// table), the team's template uploaded with its unmatched heading kept, the template removed, the sign-off state
// recorded by a reviewer, the empty state, and a viewer who cannot upload. Features are made through the Features API.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { api, registerProject, registerUrl, signInAs, TEMPLATE_FILE } from './register-helpers.ts';
import { readForm, requirementCells } from '../../server/src/reqregister/form-readback.ts';
import type { Role } from './global-setup.ts';

test.describe.configure({ mode: 'serial' });

const ASSUMED = "Outline assumed until the team's template arrives.";
/** R-0051 of the synthetic register: the multi-line requirement. */
const MULTI = 'The mail room shall scan paper claims each day.\nEach scanned claim shall show:\n- the member ID\n- the provider ID\n- the date received';
const PAPER = 'F-3.1.2-01';
const CRED = 'F-2.1.1-01';
let key = '';

async function open(browser: Browser, role: Role, width = 1440): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'forms'));
  await expect(page.getByTestId('forms-outline')).toBeVisible();
  return page;
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Forms e2e' });
  const c = await api('author');
  try {
    const summary = await (await c.get(`/api/projects/${key}/register`)).json() as { rev: number };
    // R-0051 is Business Process in the sheet; a feature takes Dev rows only, so a person sets it to Dev first
    const row = await (await c.get(`/api/projects/${key}/register/rows/R-0051`)).json() as { row: { requirement: string } };
    expect(row.row.requirement).toBe(MULTI);
    const s = await c.post(`/api/projects/${key}/register/rows/solution`, { data: { ids: ['R-0051'], solution: 'Dev', rev: summary.rev } });
    expect(s.ok(), await s.text()).toBeTruthy();
    for (const [name, anchor, rowIds] of [['Paper claims capture', '3.1.2', ['R-0051', 'R-0052']], ['Provider credential tracking', '2.1.1', ['R-0020', 'R-0021', 'R-0022', 'R-0023']]] as const) {
      const r = await c.post(`/api/projects/${key}/register/features`, { data: { name, anchor, rowIds } });
      expect(r.ok(), await r.text()).toBeTruthy();
    }
    // after the feature is made, a person changes R-0023 to Config: the form lists it as what it is, with a note
    const rev = ((await (await c.get(`/api/projects/${key}/register`)).json()) as { rev: number }).rev;
    const cfg = await c.post(`/api/projects/${key}/register/rows/solution`, { data: { ids: ['R-0023'], solution: 'Config', rev } });
    expect(cfg.ok(), await cfg.text()).toBeTruthy();
  } finally { await c.dispose(); }
});

test('a row of a feature that is not Dev is listed with the note "Solution is not Dev", in the preview and in Word', async ({ browser }) => {
  const page = await open(browser, 'author');
  const row = page.locator(`tr[data-feature="${CRED}"]`);
  await row.getByRole('button', { name: `Preview the form of ${CRED}` }).click();
  const preview = page.getByTestId('forms-preview');
  await expect(preview.locator('tr[data-row="R-0023"]').getByTestId('forms-not-dev')).toHaveText(/^Solution is not Dev \(Config\)\./);
  await expect(preview.locator('tr[data-row="R-0020"]').getByTestId('forms-not-dev')).toHaveCount(0);
  await expect(preview.getByTestId('forms-preview-anchor')).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(`forms-docx-${CRED}`).click()]);
  const doc = await readForm(readFileSync((await dl.path())!));
  const t = doc.tables.find((x) => x[0]?.[0] === 'Register ID')!;
  expect(t.find((r) => r[0].startsWith('R-0023'))![0]).toContain('Solution is not Dev (Config).');
  expect(requirementCells(doc).has('R-0023')).toBe(true);
  await page.context().close();
});

test('the assumed note, a preview with the multi-line requirement intact, and a Word file opened', async ({ browser }) => {
  const page = await open(browser, 'author');
  await expect(page.getByTestId('forms-assumed-note')).toContainText(ASSUMED);
  const row = page.locator(`tr[data-feature="${PAPER}"]`);
  await expect(row).toContainText('Paper claims capture');
  await expect(row).toContainText('Not sized yet');
  await expect(row.locator('.forms-signoff-cell .pill')).toHaveText(/Not sent/);

  await row.getByRole('button', { name: `Preview the form of ${PAPER}` }).click();
  const preview = page.getByTestId('forms-preview');
  await expect(preview).toBeFocused();
  await expect(preview.getByTestId('forms-preview-assumed')).toContainText(ASSUMED);
  const cell = preview.locator('tr[data-row="R-0051"] .forms-verbatim');
  expect(await cell.evaluate((e) => e.textContent)).toBe(MULTI);
  expect(await cell.evaluate((e) => getComputedStyle(e).whiteSpace)).toBe('pre-wrap');
  await expect(preview.getByRole('heading', { name: 'Sign-off', exact: true })).toBeVisible();
  await expect(preview.locator('.forms-open').first()).toContainText('Open');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(`forms-docx-${PAPER}`).click()]);
  expect(dl.suggestedFilename()).toBe(`${key}-feature-form-${PAPER}.docx`);
  const doc = await readForm(readFileSync((await dl.path())!));
  expect(requirementCells(doc).get('R-0051')).toBe(MULTI);
  const signoff = doc.tables.find((t) => t[0].join('|') === 'Name|Role|Decision|Date|Signature')!;
  expect(signoff).toHaveLength(4);
  expect(signoff.slice(1).flat().every((c) => c === '')).toBe(true);
  expect(doc.paragraphs.map((p) => p.text)).toContain('Sign-off happens on this form. Document Forge only records the state a person sets.');
  expect(doc.paragraphs.some((p) => p.text.includes(ASSUMED))).toBe(true);
  await page.context().close();
});

test("the team's template becomes the outline with its unmatched heading kept, then is removed", async ({ browser }) => {
  const page = await open(browser, 'author');
  await page.getByTestId('forms-template-input').setInputFiles(TEMPLATE_FILE);
  await expect(page.getByTestId('forms-say')).toContainText('Template uploaded: 9 headings read');
  await expect(page.getByTestId('forms-assumed-note')).toHaveCount(0);
  await expect(page.getByTestId('forms-outline-source')).toContainText('feature-form-template.docx');
  const items = page.locator('.forms-outline-list li');
  await expect(items).toHaveCount(9);
  await expect(items.first()).toContainText('Overview of the feature');
  const vendor = items.filter({ hasText: 'Delivery notes for the vendor' });
  await expect(vendor).toHaveAttribute('data-kind', 'unmatched');
  await expect(vendor).toContainText('To be completed by the team');

  await page.locator(`tr[data-feature="${CRED}"]`).getByRole('button', { name: `Preview the form of ${CRED}` }).click();
  const preview = page.getByTestId('forms-preview');
  await expect(preview.locator('.forms-heading').first()).toHaveText('Overview of the feature');
  await expect(preview.getByTestId('forms-preview-assumed')).toHaveCount(0);
  await expect(preview.locator('.forms-section.unmatched')).toContainText('To be completed by the team');

  await page.getByTestId('forms-template-remove').click();
  await page.getByTestId('forms-template-remove-confirm').click();
  await expect(page.getByTestId('forms-say')).toContainText('Template removed');
  await expect(page.getByTestId('forms-assumed-note')).toContainText(ASSUMED);
  await expect(preview.getByTestId('forms-preview-assumed')).toContainText(ASSUMED);
  await page.context().close();
});

test('a reviewer records a sign-off state, shown with the role and the date', async ({ browser }) => {
  const page = await open(browser, 'reviewer');
  await expect(page.getByTestId('forms-template-upload')).toBeDisabled();
  const row = page.locator(`tr[data-feature="${CRED}"]`);
  await row.getByLabel(`Sign-off state of ${CRED}`).selectOption('signed-off');
  await row.getByRole('button', { name: 'Record' }).click();
  await expect(page.getByTestId('forms-say')).toContainText(`Sign-off state of ${CRED} recorded as Signed off`);
  await expect(row.locator('.forms-signoff-cell .pill')).toHaveText(/Signed off/);
  await expect(row).toContainText('Set by a reviewer on');
  await page.context().close();
});

test('a viewer reads and downloads but cannot upload a template or record a state', async ({ browser }) => {
  const page = await open(browser, 'viewer', 1024);
  const upload = page.getByTestId('forms-template-upload');
  await expect(upload).toBeDisabled();
  await expect(page.locator('.tip-host').filter({ has: upload })).toContainText('Only an author or an admin can upload or remove the feature form template.');
  const row = page.locator(`tr[data-feature="${CRED}"]`);
  await expect(row.getByLabel(`Sign-off state of ${CRED}`)).toBeDisabled();
  await expect(row.getByRole('button', { name: 'Record' })).toBeDisabled();
  await expect(page.getByTestId('forms-download-all')).toHaveAttribute('href', /all\.zip$/);
  const c = await api('viewer');
  const r = await c.post(`/api/projects/${key}/register/forms/template`, { multipart: { file: { name: 't.docx', mimeType: 'application/octet-stream', buffer: readFileSync(TEMPLATE_FILE) } } });
  expect(r.status()).toBe(403);
  await c.dispose();
  await page.context().close();
});

test('with no features the tab sends the person to Features', async ({ browser }) => {
  key = await registerProject({ name: 'Forms e2e empty' });
  const page = await open(browser, 'author');
  await expect(page.getByText('No features yet, so no forms')).toBeVisible();
  await page.getByRole('link', { name: 'Go to Features' }).click();
  await expect(page).toHaveURL(/\/register\/features$/);
  await page.context().close();
});
