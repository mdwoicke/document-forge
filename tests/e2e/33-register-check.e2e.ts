// Register > Check on a new register project: the banner blocked with the error count, Solution spelling normalised in
// one click, the rows typed "Development" set to Dev, the two descoped rows decided, a near-duplicate dismissed with a
// reason and put back, the warnings acknowledged ("Passes with N warnings"), the acknowledgement void after a change,
// the Excel file downloaded and opened, and a viewer who can neither fix nor acknowledge.
// Makes its own projects through the API (register-helpers.ts); does not need 02-pipeline.
import { test, expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { readFileSync, writeFileSync } from 'node:fs';
import { REGISTER_FILE, api, confirmRegister, createProject, registerProject, registerUrl, signInAs, uploadRegister } from './register-helpers.ts';
import type { CheckReport } from '../../shared/reqregister-lint.ts';

test.describe.configure({ mode: 'serial' });

let key = '';
const report = async (): Promise<CheckReport> => {
  const c = await api('viewer');
  const r = await c.get(`/api/projects/${key}/register/check`);
  expect(r.ok()).toBeTruthy();
  const out = await r.json() as CheckReport;
  await c.dispose();
  return out;
};
const said = (page: Page) => page.getByTestId('register-check-said');
const banner = (page: Page) => page.getByTestId('register-gate');
const section = (page: Page, rule: string) => page.getByTestId(`register-check-section-${rule}`);

async function openCheck(page: Page, role: 'author' | 'reviewer' | 'viewer' | 'admin', k = key) {
  await signInAs(page, role);
  await page.goto(registerUrl(k, 'check'));
  await expect(page.getByTestId('register-check')).toBeVisible();
  await expect(banner(page)).toBeVisible();
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Dental register check e2e' });
});

test('the banner says blocked with the error count; the sections come errors first', async ({ page }) => {
  await openCheck(page, 'author');
  await expect(banner(page)).toHaveAttribute('data-state', 'blocked');
  await expect(banner(page)).toContainText('Blocked: 9 errors must be fixed before the Jira file can be made');
  const rules = await page.locator('[data-testid^="register-check-section-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('register-check-section-', '')));
  expect(rules.slice(0, 5)).toEqual(['requirement-blank', 'solution-unknown', 'capability-missing', 'capability-top-level', 'descoped-undecided']);
  // Rows are links that open the row on Rows.
  await expect(section(page, 'person-name').getByRole('link', { name: 'R-0038' })).toHaveAttribute('href', `#/p/${key}/register/rows/R-0038`);
  // The person's name never shows in the finding's words.
  await expect(section(page, 'person-name')).not.toContainText('Okafor');
});

test('normalise the Solution spelling in one click, set "Development" to Dev and decide the two descoped rows', async ({ page }) => {
  await openCheck(page, 'author');
  await section(page, 'solution-spelling').getByRole('button', { name: 'Normalise 8 rows' }).click();
  await expect(said(page)).toContainText('Solution spelling normalised on 8 rows.');
  await expect(section(page, 'solution-spelling')).toHaveCount(0);

  const dev = section(page, 'solution-unknown').getByTestId('register-finding').filter({ hasText: '"Development"' });
  await dev.getByRole('combobox').selectOption('Dev');
  await dev.getByRole('button', { name: 'Set' }).click();
  await expect(said(page)).toContainText('Solution set on 1 row.');
  await expect(section(page, 'solution-unknown')).not.toContainText('"Development"');
  await expect(banner(page)).toContainText('Blocked: 8 errors');

  for (let i = 0; i < 2; i++) {
    await section(page, 'descoped-undecided').getByRole('button', { name: 'Leave out of Jira' }).first().click();
    await expect(said(page)).toContainText('1 row left out of Jira.');
    await expect(banner(page)).toContainText(`Blocked: ${7 - i} errors`);
  }
  await expect(section(page, 'descoped-undecided')).toHaveCount(0);
});

test('with the other errors fixed, dismiss a near-duplicate with a reason, put it back, then acknowledge', async ({ page }) => {
  // The remaining errors are register work: rows with no epic are moved to a capability in scope, and R-0012's blank
  // requirement is typed in a newer copy of the register. Leaving them out of Jira is refused (only rows under a descoped
  // capability or with a struck-through requirement may be left out).
  const c = await api('author');
  let r = await report();
  for (const f of r.open.filter((x) => x.rule === 'solution-unknown')) {
    r = await report();
    const res = await c.post(`/api/projects/${key}/register/rows/solution`, { data: { fromText: f.fix!.kind === 'set-solution' ? f.fix!.fromText : '', solution: 'Config', rev: r.rev } });
    expect(res.ok()).toBeTruthy();
  }
  r = await report();
  const errRows = [...new Set(r.open.filter((x) => x.severity === 'error').flatMap((x) => x.rowIds))].sort();
  expect(errRows).toEqual(['R-0012', 'R-0019', 'R-0040', 'R-0062']);
  const refused = await c.post(`/api/projects/${key}/register/rows/decision`, { data: { ids: errRows, action: 'exclude', rev: r.rev } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.message).toContain('cannot be left out of Jira');
  expect((await c.post(`/api/projects/${key}/register/rows/decision`, { data: { ids: ['R-0019', 'R-0040', 'R-0062'], action: 'move', capability: '1.1.1', rev: r.rev } })).ok()).toBeTruthy();
  // a newer copy of the register with R-0012's requirement typed into Final Requirement (it sat in Notes)
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(REGISTER_FILE) as unknown as ArrayBuffer);
  const sheet = wb.getWorksheet('Register')!;
  expect(sheet.getCell('D15').text).toBe('');
  sheet.getCell('D15').value = sheet.getCell('J15').text;
  const copy = test.info().outputPath('register-v2.xlsx');
  writeFileSync(copy, Buffer.from(await wb.xlsx.writeBuffer()));
  const preview = await uploadRegister(key, { file: copy, name: 'register-v2.xlsx', ctx: c });
  expect(preview.replacement).toMatchObject({ added: 1, gone: 1, goneIds: ['R-0012'] });
  expect((await c.post(`/api/projects/${key}/register/import/confirm`)).ok()).toBeTruthy();
  await c.dispose();
  expect((await report()).gate.errors).toBe(0);

  await openCheck(page, 'author');
  await expect(banner(page)).toHaveAttribute('data-state', 'needs-acknowledging');
  const before = await report();
  const dup = section(page, 'near-duplicate').getByTestId('register-finding').first();
  const dupText = (await dup.locator('.reg-finding-msg').textContent())!;
  await dup.getByRole('button', { name: 'Dismiss with a reason' }).click();
  await dup.getByTestId('register-dismiss-confirm').click();
  await expect(dup.getByText('Say why this finding does not need fixing.')).toBeVisible();
  await dup.getByLabel(/Why does this not need fixing/).fill('Both rows are needed: one for the county file, one for the state file.');
  await dup.getByTestId('register-dismiss-confirm').click();
  await expect(said(page)).toContainText('Finding dismissed.');
  await expect(page.getByTestId('register-check-dismissed-toggle')).toHaveText(/Dismissed \(1\)/);
  await expect(page.getByTestId('register-check-dismissed-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('register-check-dismissed-toggle').click();
  const item = page.getByTestId('register-dismissed-item');
  await expect(item).toContainText(dupText);
  await expect(item).toContainText('Dismissed by the author role on');
  await expect(item).toContainText('Both rows are needed');
  await item.getByRole('button', { name: 'Put back' }).click();
  await expect(said(page)).toContainText('Finding put back.');
  await expect(page.getByTestId('register-check-dismissed-toggle')).toHaveText(/Dismissed \(0\)/);

  const n = before.gate.warnings;
  await banner(page).getByRole('button', { name: `Acknowledge ${n} warnings` }).click();
  await expect(banner(page)).toHaveAttribute('data-state', 'passes-with-warnings');
  await expect(banner(page)).toContainText(`Passes with ${n} warnings`);
  await expect(said(page)).toContainText(`${n} warnings acknowledged.`);
});

test('a change to the warnings voids the acknowledgement', async ({ page }) => {
  await openCheck(page, 'author');
  await expect(banner(page)).toHaveAttribute('data-state', 'passes-with-warnings');
  const dup = section(page, 'near-duplicate').getByTestId('register-finding').first();
  await dup.getByRole('button', { name: 'Dismiss with a reason' }).click();
  await dup.getByLabel(/Why does this not need fixing/).fill('Both are needed.');
  await dup.getByTestId('register-dismiss-confirm').click();
  await expect(said(page)).toContainText('Finding dismissed.');
  await expect(banner(page)).toHaveAttribute('data-state', 'needs-acknowledging');
  await expect(banner(page)).toContainText('not yet acknowledged');
});

test('download the check as Excel and open it', async ({ page }) => {
  await openCheck(page, 'author');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('register-check-download').click()]);
  expect(dl.suggestedFilename()).toMatch(new RegExp(`^${key}-register-check-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(await dl.path()) as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Findings')!;
  expect((ws.getRow(1).values as unknown[]).slice(1, 4)).toEqual(['Rule', 'Severity', 'Row id']);
  expect(ws.rowCount).toBeGreaterThan(20);
  expect(wb.getWorksheet('How to read this')).toBeTruthy();
  let formula = 0;
  ws.eachRow((row) => row.eachCell((cell) => { if (cell.type === ExcelJS.ValueType.Formula) formula++; }));
  expect(formula).toBe(0);
});

test('a viewer cannot fix or acknowledge; every control says why', async ({ page }) => {
  const fresh = await registerProject({ name: 'Viewer check e2e' });
  await openCheck(page, 'viewer', fresh);
  await expect(banner(page)).toHaveAttribute('data-state', 'blocked');
  await expect(page.getByRole('button', { name: 'Normalise 8 rows' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Leave out of Jira' }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Set', exact: true }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Dismiss with a reason' }).first()).toBeDisabled();
  await expect(page.getByText('Only the author or admin roles can fix rows. You can read the check and download it.').first()).toBeAttached();
  await expect(page.getByTestId('register-check-download')).toBeVisible();
  // On a project that needs acknowledging, the viewer's Acknowledge button is disabled with the reason.
  await openCheck(page, 'viewer');
  await expect(banner(page)).toHaveAttribute('data-state', 'needs-acknowledging');
  await expect(banner(page).getByRole('button', { name: /^Acknowledge/ })).toBeDisabled();
  await expect(page.getByText('Only the reviewer, author or admin roles can acknowledge warnings. You can read the check.')).toBeAttached();
});

test('a struck-through requirement is left out of Jira from the Check tab, and put back from its row', async ({ page, browser }) => {
  // a copy of the register with R-0001's Final Requirement struck through
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(REGISTER_FILE) as unknown as ArrayBuffer);
  wb.getWorksheet('Register')!.getCell('D4').font = { strike: true };
  const copy = test.info().outputPath('register-struck.xlsx');
  writeFileSync(copy, Buffer.from(await wb.xlsx.writeBuffer()));
  const struck = await createProject('Struck requirement check e2e');
  await uploadRegister(struck, { file: copy, name: 'register-struck.xlsx' });
  await confirmRegister(struck);

  // a viewer sees the button disabled with the reason
  const viewer = await browser.newPage();
  await openCheck(viewer, 'viewer', struck);
  await expect(section(viewer, 'requirement-struck').getByTestId('register-fix-exclude')).toBeDisabled();
  await viewer.close();

  await openCheck(page, 'author', struck);
  const sec = section(page, 'requirement-struck');
  await expect(sec).toContainText('R-0001');
  await expect(banner(page)).toContainText('Blocked: 10 errors');
  await sec.getByTestId('register-fix-exclude').click();
  await expect(said(page)).toContainText('1 row left out of Jira.');
  await expect(banner(page)).toContainText('Blocked: 9 errors');
  await expect(section(page, 'requirement-struck')).toHaveCount(0);

  // R-0001 is not under a descoped capability, so it is put back from its own row
  await page.goto(`/#/p/${struck}/register/rows/R-0001`);
  await expect(page.getByTestId('row-detail')).toContainText('Left out of Jira');
  await page.getByTestId('row-put-back').click();
  await expect(page.getByTestId('row-put-back')).toHaveCount(0);
  const c = await api('viewer');
  const after = await (await c.get(`/api/projects/${struck}/register/check`)).json() as CheckReport;
  await c.dispose();
  expect(after.gate.errors).toBe(10);
  expect(after.open.filter((x) => x.rule === 'requirement-struck').map((x) => x.rowIds)).toEqual([['R-0001']]);
});
