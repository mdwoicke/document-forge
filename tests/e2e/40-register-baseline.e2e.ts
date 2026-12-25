// Register > Baseline on a new register project of its own (no 02-pipeline needed): the assumed layout note, the
// synthetic current-system document uploaded on the tab and its columns confirmed, the counts per tag, "confirm all
// shown", one tag changed, a feature confirmed as existing before and read back from the feature form (through the forms
// API), the Excel sheet downloaded and opened, a viewer who sees every write control disabled, one keyboard-only pass,
// and the document deleted. The feature is made through the Features API from Dev rows R-0001 to R-0003.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { api, BASELINE_FILE_PATH, registerProject, registerUrl, signInAs } from './register-helpers.ts';
import type { Role } from './global-setup.ts';

test.describe.configure({ mode: 'serial' });

const FEATURE = 'F-1.1.1-01';
let key = '';

async function open(browser: Browser, role: Role, width = 1440): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'baseline'));
  await expect(page.getByTestId('baseline-document')).toBeVisible();
  return page;
}

/** Presses Tab until the element with this accessible label (or test id) has focus. */
async function tabTo(page: Page, match: { label?: string; testid?: string }, max = 400): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate((m) => {
      const a = document.activeElement as HTMLElement | null;
      if (!a) return false;
      return (m.label && a.getAttribute('aria-label') === m.label) || (m.testid && a.getAttribute('data-testid') === m.testid) || false;
    }, match);
    if (hit) return;
  }
  throw new Error(`Tab never reached ${JSON.stringify(match)}`);
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Baseline e2e' });
  const c = await api('author');
  try {
    const r = await c.post(`/api/projects/${key}/register/features`, { data: { name: 'Unified enrollment intake', anchor: '1.1.1', rowIds: ['R-0001', 'R-0002', 'R-0003'] } });
    expect(r.ok(), await r.text()).toBeTruthy();
    expect(((await r.json()) as { feature: { id: string } }).feature.id).toBe(FEATURE);
  } finally { await c.dispose(); }
});

test('upload, confirm the columns, see the counts, confirm all shown, change one tag, confirm a feature that existed before, download the sheet', async ({ browser }) => {
  const page = await open(browser, 'author');
  await expect(page.getByTestId('baseline-assumed')).toContainText('assumed until the team');
  await expect(page.getByTestId('baseline-meaning')).toContainText('at least 50% alike');

  // upload on the tab; Forge guesses header row 3 and the four columns
  await page.getByTestId('baseline-file-input').setInputFiles(BASELINE_FILE_PATH);
  const map = page.getByTestId('baseline-mapping');
  await expect(map).toBeVisible();
  await expect(page.getByTestId('baseline-map-header')).toHaveValue('3');
  await expect(page.getByTestId('baseline-map-key')).toHaveValue('1');
  await expect(page.getByTestId('baseline-map-description')).toHaveValue('3');
  await expect(page.getByTestId('baseline-map-group')).toHaveValue('4');
  await expect(map.locator('tbody tr').first()).toContainText('LEG-101');
  await page.getByTestId('baseline-map-confirm').click();
  await expect(page.getByTestId('baseline-say')).toContainText('40 items read');

  // the counts per tag, all suggestions
  await expect(page.getByTestId('baseline-count-carried')).toHaveText('15 Carried: 0 confirmed, 15 suggestions');
  await expect(page.getByTestId('baseline-count-changed')).toHaveText('11 Changed: 0 confirmed, 11 suggestions');
  await expect(page.getByTestId('baseline-count-new')).toHaveText('36 New: 0 confirmed, 36 suggestions');
  // the matched text is beside the row
  const r23 = page.locator('tr[data-row="R-0023"]');
  await expect(r23).toHaveAttribute('data-tag', 'changed');
  await expect(r23).toContainText('LEG-304');
  await expect(r23).toContainText('58% alike');

  // confirm all shown (every page)
  await expect(page.getByTestId('baseline-confirm-all')).toHaveText('Confirm all 62 suggestions shown');
  await page.getByTestId('baseline-confirm-all').click();
  await expect(page.getByTestId('baseline-count-carried')).toHaveText('15 Carried: 15 confirmed, 0 suggestions');
  await expect(page.getByTestId('baseline-count-new')).toHaveText('36 New: 36 confirmed, 0 suggestions');
  await expect(page.getByTestId('baseline-disagree')).toBeVisible();

  // change one tag: R-0013 from Carried to New
  const r13 = page.locator('tr[data-row="R-0013"]');
  await r13.getByRole('button', { name: 'Change the tag of R-0013' }).click();
  await page.getByRole('radio', { name: /^New:/ }).check();
  await page.getByTestId('baseline-change-save').click();
  await expect(page.getByTestId('baseline-say')).toContainText('confirmed as New');
  await expect(r13).toHaveAttribute('data-tag', 'new');
  await expect(r13).toHaveAttribute('data-state', 'confirmed');
  await expect(page.getByTestId('baseline-count-carried')).toHaveText('14 Carried: 14 confirmed, 0 suggestions');

  // the feature that existed before: suggested, then confirmed by a person
  const fr = page.locator(`tr[data-feature="${FEATURE}"]`);
  await expect(fr.getByTestId('baseline-feature-text')).toHaveText('Suggestion: existed before as "Legacy enrollment intake", 3 of 3 rows match its items. The old form may be reused.');
  await fr.getByRole('button', { name: `Confirm that ${FEATURE} existed before` }).click();
  await expect(fr.getByTestId('baseline-feature-text')).toContainText('Confirmed: existed before as "Legacy enrollment intake"');
  // the feature form's data carries it (the preview may not show it yet)
  const c = await api('viewer');
  try {
    const form = await (await c.get(`/api/projects/${key}/register/forms/${FEATURE}`)).json() as { sections: { block?: { id: string; existedBefore?: string | null } }[] };
    const nw = form.sections.map((s) => s.block).find((b) => b?.id === 'new');
    expect(nw?.existedBefore).toBe('Existed in the current system as: Legacy enrollment intake (LEG-101, LEG-102, LEG-103)');
  } finally { await c.dispose(); }

  // the sheet
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('baseline-download').click()]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync((await dl.path())!) as never);
  const ws = wb.getWorksheet('Baseline tags')!;
  expect(ws.rowCount).toBe(63);
  let r13Tag = '';
  ws.eachRow((r) => { if (r.getCell(1).value === 'R-0013') r13Tag = String(r.getCell(5).value); });
  expect(r13Tag).toBe('New');
  await page.context().close();
});

test('a viewer sees every write control disabled, with the reason', async ({ browser }) => {
  const page = await open(browser, 'viewer', 1024);
  await expect(page.getByTestId('baseline-count-carried')).toBeVisible();
  for (const id of ['baseline-delete', 'baseline-confirm-all']) await expect(page.getByTestId(id)).toBeDisabled();
  const row = page.locator('tr[data-row="R-0013"]');
  await expect(row.getByRole('button', { name: 'Change the tag of R-0013' })).toBeDisabled();
  await expect(row.getByRole('button', { name: 'Clear the confirmed tag of R-0013' })).toBeDisabled();
  await expect(page.locator(`tr[data-feature="${FEATURE}"] select`)).toBeDisabled();
  await expect(page.getByTestId('baseline-rows')).toContainText('Your role is viewer. Only an author or an admin');
  // the download is a read, so it stays
  await expect(page.getByTestId('baseline-download')).toBeVisible();
  // no horizontal page scroll at 1024
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.context().close();
});

test('keyboard only: filter to Changed, clear a confirmed tag and confirm its suggestion again', async ({ browser }) => {
  const page = await open(browser, 'author');
  await tabTo(page, { testid: 'baseline-filter-tag' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('baseline-filter-tag')).toHaveValue('changed');
  await expect(page.locator('tr[data-row]')).toHaveCount(11);
  await tabTo(page, { label: 'Clear the confirmed tag of R-0039' });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('baseline-say')).toContainText('1 tag cleared');
  await expect(page.locator('tr[data-row="R-0039"]')).toHaveAttribute('data-state', 'suggested');
  await tabTo(page, { label: 'Confirm the suggested tag of R-0039' });
  await page.keyboard.press('Enter');
  await expect(page.locator('tr[data-row="R-0039"]')).toHaveAttribute('data-state', 'confirmed');
  await expect(page.getByTestId('baseline-say')).toContainText('1 row confirmed as suggested');
  await page.context().close();
});

test('the document is deleted with its tags and feature links; the register is unchanged', async ({ browser }) => {
  const page = await open(browser, 'author');
  await page.getByTestId('baseline-delete').click();
  await page.getByTestId('baseline-delete-confirm').click();
  await expect(page.getByTestId('baseline-say')).toContainText('The current-system document is deleted');
  await expect(page.getByTestId('baseline-upload')).toBeVisible();
  await expect(page.getByTestId('baseline-counts')).toHaveCount(0);
  const c = await api('viewer');
  try {
    const form = await (await c.get(`/api/projects/${key}/register/forms/${FEATURE}`)).json() as { sections: { block?: { id: string; existedBefore?: string | null } }[] };
    expect(form.sections.map((s) => s.block).find((b) => b?.id === 'new')?.existedBefore ?? null).toBeNull();
    const sum = await (await c.get(`/api/projects/${key}/register`)).json() as { counts: { rows: number } };
    expect(sum.counts.rows).toBe(62);
  } finally { await c.dispose(); }
  await page.context().close();
});
