// Register > Set up > write-back on a new register project of its own: the workbook downloaded and read back (changed
// cells, the two added columns, the "Forge changes" sheet, every Final Requirement cell equal to the original), keys
// typed into the downloaded workbook and recorded, keys recorded from a synthetic Jira export CSV with its refusals
// listed and a replacement ticked, a viewer who sees the key controls disabled with the reason, and one keyboard-only pass.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { api, registerProject, registerUrl, signInAs, REGISTER_FILE } from './register-helpers.ts';
import { registerDescription, storySummary } from '../../server/src/reqregister/verbatim.ts';
import type { Role } from './global-setup.ts';

test.describe.configure({ mode: 'serial' });

const FEATURE = 'F-2.1.1-01';
const FEATURE_NAME = 'Provider credential tracking';
let key = '';

async function open(browser: Browser, role: Role, width = 1280): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'setup'));
  await expect(page.getByTestId('register-writeback').getByRole('heading', { name: 'Write back to the register workbook' })).toBeVisible();
  return page;
}

const textOf = (v: ExcelJS.CellValue): string => {
  if (v == null) return '';
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  if (typeof v === 'object' && 'text' in v) return String((v as { text: unknown }).text);
  return String(v);
};
async function load(bytes: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as never);
  return wb;
}
/** The column of a heading in the register's header row (row 3). */
function col(ws: ExcelJS.Worksheet, header: string): number {
  let at = 0;
  ws.getRow(3).eachCell((c, n) => { if (textOf(c.value).trim().toLowerCase() === header.toLowerCase()) at = n; });
  expect(at, `column "${header}"`).toBeGreaterThan(0);
  return at;
}
/** The sheet row of a register row, by the Register ID column of the downloaded workbook. */
function rowOf(ws: ExcelJS.Worksheet, id: string): number {
  const c = col(ws, 'Register ID');
  for (let r = 4; r <= ws.rowCount; r++) if (textOf(ws.getCell(r, c).value) === id) return r;
  throw new Error(`${id} not in the workbook`);
}
async function rowKey(id: string): Promise<string> {
  const c = await api('viewer');
  try { return ((await (await c.get(`/api/projects/${key}/register/rows/${id}`)).json()) as { row: { jiraKey: string } }).row.jiraKey; } finally { await c.dispose(); }
}
async function download(page: Page, how: 'click' | 'keyboard' = 'click'): Promise<Buffer> {
  const link = page.getByTestId('wb-download');
  const [dl] = await Promise.all([page.waitForEvent('download'), how === 'click' ? link.click() : link.press('Enter')]);
  expect(dl.suggestedFilename()).toBe(`${key}-requirements-register-with-forge-changes.xlsx`);
  return readFileSync((await dl.path())!);
}

test.beforeAll(async () => {
  key = await registerProject({ name: 'Write-back e2e' });
  const c = await api('author');
  try {
    const rev = ((await (await c.get(`/api/projects/${key}/register`)).json()) as { rev: number }).rev;
    // a person sets R-0051 (Business Process in the sheet) to Dev, so its Solution cell is written
    const s = await c.post(`/api/projects/${key}/register/rows/solution`, { data: { ids: ['R-0051'], solution: 'Dev', rev } });
    expect(s.ok(), await s.text()).toBeTruthy();
    const f = await c.post(`/api/projects/${key}/register/features`, { data: { name: FEATURE_NAME, anchor: '2.1.1', rowIds: ['R-0020', 'R-0021', 'R-0022', 'R-0023'] } });
    expect(f.ok(), await f.text()).toBeTruthy();
  } finally { await c.dispose(); }
});

test('the workbook downloaded and read back: changed cells, the two added columns, the changes sheet, requirements equal', async ({ browser }) => {
  const page = await open(browser, 'author');
  const panel = page.getByTestId('register-writeback');
  await expect(panel.getByTestId('wb-writes')).toContainText('1 Solution cell');
  await expect(panel.getByTestId('wb-writes')).toContainText('4 Feature cells');
  await expect(panel.getByTestId('wb-writes')).toContainText('Register ID on 62 rows');
  await expect(panel.getByTestId('wb-assumed')).toContainText('ASSUMED');
  await expect(panel.getByTestId('wb-download-part')).toContainText('Each changed cell is filled light yellow, and a sheet called "Forge changes" lists every change');
  await panel.getByTestId('wb-columns').locator('summary').click();
  await expect(panel.getByTestId('wb-columns')).toContainText('Register ID, column L ("Register ID"): Added after the last used column of the sheet.');
  await panel.getByTestId('wb-fidelity').locator('summary').click();
  await expect(panel.getByTestId('wb-fidelity')).toContainText('a note on an empty cell is dropped');
  await expect(panel.getByTestId('wb-fidelity')).toContainText('charts, pivot tables');

  const wb = await load(await download(page));
  const orig = await load(readFileSync(REGISTER_FILE));
  expect(wb.worksheets.map((w) => w.name)).toEqual([...orig.worksheets.map((w) => w.name), 'Forge changes']);
  const ws = wb.getWorksheet('Register')!;
  const os = orig.getWorksheet('Register')!;
  const jira = col(ws, 'Jira key');
  const rid = col(ws, 'Register ID');
  expect(jira).toBe(os.actualColumnCount + 1);
  expect(rid).toBe(jira + 1);
  expect(textOf(ws.getCell(rowOf(ws, 'R-0020'), col(ws, 'Feature')).value)).toBe(`${FEATURE} ${FEATURE_NAME}`);
  const solCell = ws.getCell(rowOf(ws, 'R-0051'), col(ws, 'Solution'));
  expect(textOf(solCell.value)).toBe('Dev');
  expect((solCell.fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFFFE699');
  // every Final Requirement cell is the original, value for value
  const req = col(os, 'Final Requirement');
  for (let r = 1; r <= os.rowCount; r++) expect(ws.getCell(r, req).value, `row ${r}`).toEqual(os.getCell(r, req).value);
  const changes = wb.getWorksheet('Forge changes')!;
  const rows: string[][] = [];
  changes.eachRow((row) => rows.push((row.values as ExcelJS.CellValue[]).slice(1).map(textOf)));
  expect(rows[0][0]).toMatch(/^Changes Document Forge wrote into this copy of the register/);
  expect(rows[1][0]).toContain('each one is filled light yellow on its sheet');
  const head = rows.findIndex((r) => r[0] === 'Sheet');
  expect(rows[head]).toEqual(['Sheet', 'Row', 'Column', 'Field', 'Register ID', 'Before', 'After', 'What']);
  expect(rows.slice(head + 1).some((r) => r[4] === 'R-0051' && r[5] === 'Business Process' && r[6] === 'Dev')).toBe(true);
  await page.context().close();
});

test('keys typed into the downloaded workbook are recorded; a bad key and a changed requirement are refused', async ({ browser }, info) => {
  const page = await open(browser, 'author');
  const wb = await load(await download(page));
  const ws = wb.getWorksheet('Register')!;
  const jira = col(ws, 'Jira key');
  ws.getCell(rowOf(ws, 'R-0001'), jira).value = 'VCDP-101';
  ws.getCell(rowOf(ws, 'R-0002'), jira).value = 'VCDP-102';
  ws.getCell(rowOf(ws, 'R-0003'), jira).value = 'vcdp 103';
  ws.getCell(rowOf(ws, 'R-0004'), jira).value = 'VCDP-104';
  ws.getCell(rowOf(ws, 'R-0004'), col(ws, 'Final Requirement')).value = 'Someone changed this requirement in Excel.';
  const file = info.outputPath('register-with-keys.xlsx');
  writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));

  await page.getByTestId('wb-file-input').setInputFiles(file);
  const pv = page.getByTestId('wb-preview');
  await expect(pv).toBeFocused();
  await expect(page.getByTestId('wb-say')).toContainText('2 keys to record.');
  await expect(pv.getByTestId('wb-writes-list')).toContainText('VCDP-101');
  await expect(pv.getByTestId('wb-refusal-key-pattern')).toContainText('The key is not a Jira key');
  await expect(pv.getByTestId('wb-refusal-key-pattern')).toContainText('vcdp 103');
  await expect(pv.getByTestId('wb-refusal-text-changed')).toContainText('is not the register\'s text for this row');
  expect(await rowKey('R-0001')).toBe('');
  await pv.getByTestId('wb-confirm').click();
  await expect(page.getByTestId('wb-say')).toHaveText('Recorded: 2 rows and 0 features got a key. 2 lines refused, nothing recorded for them. The file was not kept.');
  await expect(page.getByTestId('wb-announce')).toHaveText(/^Recorded: 2 rows/);
  await expect(page.getByTestId('wb-key-status')).toContainText('Keys recorded now: 2 rows of 62 rows');
  expect(await rowKey('R-0001')).toBe('VCDP-101');
  expect(await rowKey('R-0004')).toBe('');
  await page.context().close();
});

test('keys from a synthetic Jira export CSV: joined three ways, refusals listed, a replacement ticked, the feature keyed', async ({ browser }, info) => {
  const c = await api('viewer');
  const reqOf = async (id: string) => ((await (await c.get(`/api/projects/${key}/register/rows/${id}`)).json()) as { row: { requirement: string } }).row.requirement;
  const sum = async (id: string) => storySummary(await reqOf(id));
  const lines = [
    ['Issue key', 'Issue Type', 'Summary', 'Description', 'Custom field (Register ID)'],
    ['VCDP-110', 'Story', await sum('R-0010'), '', 'R-0010'],
    ['VCDP-111', 'Story', await sum('R-0011'), registerDescription(await reqOf('R-0011'), [['Register ID', 'R-0011']]), ''],
    ['VCDP-124', 'Story', await sum('R-0024'), '', ''],
    ['VCDP-900', 'Story', `Feature ${FEATURE}: ${FEATURE_NAME}`, '', ''],
    ['VCDP-950', 'Sub-task', 'Development: anything', '', ''],
    ['VCDP-113', 'Story', 'A summary no row has', '', ''],
    ['VCDP-114', 'Story', await sum('R-0014'), '', 'R-0014'],
    ['VCDP-114', 'Story', await sum('R-0015'), '', 'R-0015'],
    ['VCDP-102', 'Story', await sum('R-0016'), '', 'R-0016'],
    ['VCDP-201', 'Story', await sum('R-0001'), '', 'R-0001'],
    ['OTHER-33', 'Story', 'Another team\'s unrelated story', '', 'R-0033'], // another register's R-0033 on a shared site
  ];
  await c.dispose();
  const file = info.outputPath('jira-export.csv');
  writeFileSync(file, lines.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\r\n'));

  const page = await open(browser, 'author');
  await page.getByTestId('wb-file-input').setInputFiles(file);
  const pv = page.getByTestId('wb-preview');
  await expect(pv).toContainText('Read as a Jira export (CSV); keys from the column "Issue key".');
  await expect(pv).toContainText('1 sub-task, epic or initiative line set apart');
  const writes = pv.getByTestId('wb-writes-list');
  for (const t of ['R-0010', 'R-0011', 'R-0024', `feature ${FEATURE}`]) await expect(writes).toContainText(t);
  await expect(writes).toContainText('Description line');
  await expect(writes).toContainText('exact Summary');
  await expect(pv.getByTestId('wb-refusal-no-match')).toContainText('No row or feature of the register matches this line');
  await expect(pv.getByTestId('wb-refusal-key-two-targets')).toContainText('This key is given to more than one row or feature in the file.');
  await expect(pv.getByTestId('wb-refusal-key-held-elsewhere')).toContainText('Recorded on R-0002.');
  await expect(pv.getByTestId('wb-refusal-summary-differs')).toContainText('the Summary is not the one the Jira file gives this row or feature');
  await expect(pv.getByTestId('wb-refusal-summary-differs')).toContainText('(OTHER-33), R-0033');
  await expect(pv.getByTestId('wb-replaces')).toContainText('R-0001: replace VCDP-101 with VCDP-201');
  await expect(pv.getByTestId('wb-confirm')).toHaveText('Record 4 keys.');
  await pv.getByTestId('wb-replace-R-0001').check();
  await expect(pv.getByTestId('wb-confirm')).toHaveText('Record 5 keys (1 replacement ticked).');
  await pv.getByTestId('wb-confirm').click();
  await expect(page.getByTestId('wb-say')).toContainText('Recorded: 4 rows and 1 feature got a key (1 key replaced).');
  expect(await rowKey('R-0001')).toBe('VCDP-201');
  expect(await rowKey('R-0024')).toBe('VCDP-124');
  expect(await rowKey('R-0014')).toBe('');
  expect(await rowKey('R-0033')).toBe('');
  const v = await api('viewer');
  try {
    const form = await (await v.get(`/api/projects/${key}/register/forms/${FEATURE}`)).json() as { sections: { block?: { id: string; featureKey?: string } }[] };
    expect(form.sections.find((s) => s.block?.id === 'jira')!.block!.featureKey).toBe('VCDP-900');
  } finally { await v.dispose(); }
  await page.context().close();
});

test('a viewer downloads but sees the key controls disabled with the reason; so does a reviewer', async ({ browser }) => {
  for (const role of ['viewer', 'reviewer'] as const) {
    const page = await open(browser, role);
    await expect(page.getByTestId('wb-download')).toBeVisible();
    const choose = page.getByTestId('wb-choose');
    await expect(choose).toBeDisabled();
    const reason = await choose.getAttribute('aria-describedby');
    expect(reason).toBeTruthy();
    await expect(page.locator(`[id="${reason}"]`)).toHaveText(`Your role is ${role}. Only an author or an admin can record Jira keys. You can still download the workbook.`);
    await expect(page.getByTestId('wb-file-input')).toBeDisabled();
    await expect(page.getByTestId('wb-why')).toHaveText(`Your role is ${role}. Only an author or an admin can record Jira keys. You can still download the workbook.`);
    await page.context().close();
  }
});

test('keyboard only: download, read what may not come through, choose a file, tick, record', async ({ browser }, info) => {
  const file = info.outputPath('jira-keyboard.csv');
  const c = await api('viewer');
  const sum = async (id: string) => storySummary(((await (await c.get(`/api/projects/${key}/register/rows/${id}`)).json()) as { row: { requirement: string } }).row.requirement);
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  writeFileSync(file, `Issue key,Register ID,Summary\r\nVCDP-301,R-0001,${q(await sum('R-0001'))}\r\nVCDP-130,R-0030,${q(await sum('R-0030'))}\r\n`);
  await c.dispose();
  const page = await open(browser, 'author', 1024);
  await page.getByTestId('wb-download').focus();
  await download(page, 'keyboard');
  await page.keyboard.press('Tab');
  const summary = page.getByTestId('wb-fidelity').locator('summary');
  await expect(summary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wb-fidelity')).toHaveAttribute('open', '');
  await page.getByTestId('wb-choose').focus();
  // In about one run in five, headless Chromium showed no file chooser for Enter on this button although the button had
  // the focus, the input was enabled and the page had user activation (a mouse click then worked). When that happens the
  // file is set on the input directly and the run says so; every other step stays keyboard only.
  const chooser = await Promise.all([page.waitForEvent('filechooser', { timeout: 8_000 }), page.keyboard.press('Enter')]).then(([c]) => c).catch(() => undefined);
  if (chooser) await chooser.setFiles(file);
  else {
    console.log('[writeback e2e] Enter opened no file chooser in headless Chromium; the file was set on the input directly');
    await page.getByTestId('wb-file-input').setInputFiles(file);
  }
  await expect(page.getByTestId('wb-preview')).toBeFocused();
  await page.keyboard.press('Tab'); // the table of keys to record is not focusable; the first control is "Replace all shown"
  await expect(page.getByTestId('wb-replace-all')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('wb-replace-R-0001')).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('wb-confirm')).toBeFocused();
  await expect(page.getByTestId('wb-confirm')).toHaveText('Record 2 keys (1 replacement ticked).');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wb-announce')).toHaveText(/^Recorded: 2 rows and 0 features got a key \(1 key replaced\)\./);
  expect(await rowKey('R-0001')).toBe('VCDP-301');
  await page.context().close();
});
