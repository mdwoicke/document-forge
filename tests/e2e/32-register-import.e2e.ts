// Register > Set up and Rows on the synthetic register (test-docs/04-requirements-register): the Intake tick box, the
// detected mapping, the import, the tree and the filters, the multi-line row read back whole, Solution set in bulk, the
// two undecided rows decided, a viewer who sees every write control disabled, one keyboard-only pass through the tree
// and the table, Change the mapping and Discard, and an admin removing a register. Each test makes its own project, so
// the spec needs no other spec before it.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { REGISTER_COUNTS, REGISTER_FILE, api, createProject, registerProject, registerUrl, signInAs, uploadFile } from './register-helpers.ts';
import type { Role } from './global-setup.ts';

test.describe.configure({ mode: 'serial' });

async function open(browser: Browser, role: Role, url: string, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await signInAs(page, role);
  await page.goto(url);
  return page;
}
async function getJson(path: string, role: Role = 'viewer'): Promise<any> {
  const c = await api(role);
  const r = await c.get(path);
  expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
  const out = await r.json();
  await c.dispose();
  return out;
}

let key = '';

test('the Intake tick box opens Set up with the detected mapping, and Import brings in 62 rows', async ({ browser }) => {
  key = await createProject('Dental register rows e2e', 'author');
  const page = await open(browser, 'author', `/#/p/${key}/intake`);
  await page.getByLabel('This workbook is a requirements register').check();
  await page.locator('#intake-files').setInputFiles(REGISTER_FILE);
  await expect(page).toHaveURL(new RegExp(`/p/${key}/register/setup`));
  const setup = page.getByTestId('setup-pending');
  await expect(setup).toBeVisible();
  await expect(setup).toContainText('requirements-register.xlsx');

  // the mapping on screen is the one the server detected: all ten columns, Jira key not in this sheet
  const pending = await getJson(`/api/projects/${key}/register/import/pending`);
  expect(pending.mappingSource).toBe('detected');
  for (const f of ['capability', 'blueprint', 'source', 'requirement', 'solution', 'futureMap', 'techItem', 'feature', 'newForNew', 'notes']) {
    await expect(page.getByTestId(`setup-col-${f}`)).toHaveValue(String(pending.mapping.columns[f]));
    await expect(page.locator(`tr[data-field="${f}"]`)).toContainText('Found by Forge');
  }
  await expect(page.getByTestId('setup-col-jiraKey')).toHaveValue('');
  await expect(page.locator('tr[data-field="jiraKey"]')).toContainText('Not in this sheet');
  await expect(page.getByTestId('setup-register-sheet')).toHaveValue('Register');
  await expect(page.getByTestId('setup-capability-sheet')).toHaveValue('Blueprint');
  await expect(page.getByTestId('setup-header-row')).toHaveValue('3');
  await expect(page.getByTestId('setup-sample').locator('tbody tr')).toHaveCount(10);
  await expect(page.getByTestId('setup-counts')).toContainText('Rows read62');
  await expect(page.getByTestId('setup-counts')).toContainText('Blank rows skipped1');

  await page.getByTestId('setup-import').click();
  await expect(page.getByTestId('setup-notice')).toContainText(`${REGISTER_COUNTS.rows} rows imported`);
  await expect(page.getByTestId('setup-active')).toBeVisible();
  await expect(page.getByTestId('setup-saved-mapping')).toContainText('Final Requirement');
  await page.getByTestId('setup-open-rows').click();
  await expect(page.getByTestId('rows-pager')).toContainText(`Rows 1 to ${REGISTER_COUNTS.rows} of ${REGISTER_COUNTS.rows}`);
  await expect(page.getByTestId('register-rows').locator('tbody tr[data-row]')).toHaveCount(REGISTER_COUNTS.rows);
  await page.context().close();
});

test('the Intake tick box on a project that already has a document says a register needs a project of its own', async ({ browser }) => {
  const other = await createProject('Project with a document e2e', 'author');
  const c = await api('author');
  const up = await c.post(`/api/projects/${other}/docs`, { multipart: { file: { name: 'kickoff-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Kickoff notes\n\nThe clerk shall call the member back within one working day.') } } });
  expect(up.status(), await up.text()).toBe(201);
  await c.dispose();
  const page = await open(browser, 'author', `/#/p/${other}/intake`);
  await page.getByLabel('This workbook is a requirements register').check();
  await page.locator('#intake-files').setInputFiles(REGISTER_FILE);
  await expect(page.getByRole('alert')).toContainText('The register was not read. This project already has documents or generated items. A register needs a project of its own: make a new project and import it there.');
  await expect(page).not.toHaveURL(/register\/setup/);
  const s = await getJson(`/api/projects/${other}/register`);
  expect(s.hasRegister).toBe(false);
  expect(s.mode.register).toBe(false);
  await page.context().close();
});

test('the tree, the Solution legend and the words filter the rows; descoped nodes say so in words', async ({ browser }) => {
  const page = await open(browser, 'author', registerUrl(key, 'rows'));
  const tree = page.getByRole('tree');
  await expect(tree.locator('[data-cap="1.3"]')).toContainText('Descoped');
  await expect(tree.locator('[data-cap="1.3"]')).toHaveClass(/descoped/);
  await expect(tree.locator('[data-cap="2.3"]')).toBeVisible();
  // open 1.3 to see the inherited mark
  await tree.locator('[data-cap="1.3"] .rr-tree-twisty').click();
  await expect(tree.locator('[data-cap="1.3.1"]')).toContainText('Descoped with 1.3');

  const byCap = await getJson(`/api/projects/${key}/register/rows?capability=3.1&limit=1`);
  await tree.locator('[data-cap="3.1"]').click();
  await expect(page.getByTestId('rows-capability-chip')).toContainText('Capability 3.1');
  await expect(page.getByTestId('rows-pager')).toContainText(`of ${byCap.total}`);
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(byCap.total);

  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  const unknown = await getJson(`/api/projects/${key}/register/rows?solution=unknown`);
  expect(unknown.total).toBe(3);
  await page.getByTestId('legend-unknown').click();
  await expect(page.getByTestId('legend-unknown')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(3);
  // a value that is not one of the three is shown as typed, with a mark, never corrected
  await expect(page.locator('tr[data-row="R-0017"]')).toContainText('Development');
  await expect(page.locator('tr[data-row="R-0017"]')).toContainText('Not one of the three');
  await page.getByTestId('legend-unknown').click();
  const words = await getJson(`/api/projects/${key}/register/rows?q=${encodeURIComponent('mail room shall scan')}`);
  expect(words.total).toBeGreaterThan(0);
  await page.getByTestId('rows-search').fill('mail room shall scan');
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(words.total);
  await page.context().close();
});

test('the multi-line row opens whole, line breaks kept, by click and by deep link', async ({ browser }) => {
  const hit = await getJson(`/api/projects/${key}/register/rows?q=${encodeURIComponent('Each scanned claim shall show')}`);
  expect(hit.total).toBe(1);
  const r = hit.rows[0];
  expect(r.requirement).toContain('\n- the member ID');

  const page = await open(browser, 'viewer', registerUrl(key, 'rows'));
  await page.getByTestId('rows-search').fill(r.id);
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(1);
  await page.locator(`tr[data-row="${r.id}"] .rr-id`).click();
  const text = page.getByTestId('row-requirement');
  await expect(text).toBeVisible();
  // compared exactly: toHaveText would collapse the white space
  expect(await text.evaluate((el) => el.textContent)).toBe(r.requirement);
  expect(await text.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
  await expect(page.getByTestId('row-detail')).toContainText('Assumption: scanning stays with the current mail room vendor.');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('row-detail')).toHaveCount(0);

  await page.goto(registerUrl(key, `rows/${r.id}`));
  await expect(page.getByTestId('row-requirement')).toBeVisible();
  expect(await page.getByTestId('row-requirement').evaluate((el) => el.textContent)).toBe(r.requirement);
  await page.goto(registerUrl(key, 'rows/R-9999'));
  await expect(page.getByTestId('row-detail')).toContainText('This row is not in the register');
  await page.context().close();
});

test('Solution is set in bulk on two rows, and the two undecided rows are decided', async ({ browser }) => {
  const page = await open(browser, 'author', registerUrl(key, 'rows'));
  await page.getByTestId('legend-unknown').click();
  await page.getByLabel('Select R-0017').check();
  await page.getByLabel('Select R-0027').check();
  await expect(page.getByTestId('rows-bulk')).toContainText('2 rows selected.');
  await page.getByTestId('bulk-dev').click();
  await expect(page.getByTestId('rows-notice')).toContainText('Solution set to Dev on 2 rows.');
  await expect(page.getByTestId('rows-announce')).toContainText('Solution set to Dev on 2 rows.');
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(1);
  for (const id of ['R-0017', 'R-0027']) {
    const d = await getJson(`/api/projects/${key}/register/rows/${id}`);
    expect(d.row.solutionText).toBe('Dev');
    expect(d.row.solutionRaw).not.toBe('Dev');
    expect(d.row.solutionSetByRole).toBe('author');
  }
  await page.getByTestId('legend-unknown').click();

  const panel = page.getByTestId('rows-descoped');
  await expect(panel).toContainText('2 rows need a decision');
  await page.getByTestId('reason-R-0016').fill('Welcome kit stays with the print vendor');
  await page.getByTestId('exclude-R-0016').click();
  await expect(page.getByTestId('rows-notice')).toContainText('R-0016 is left out of Jira.');
  await page.getByTestId('move-to-R-0018').selectOption('2.1');
  await page.getByTestId('move-R-0018').click();
  await expect(page.getByTestId('rows-notice')).toContainText('R-0018 moved to capability 2.1.');
  await expect(panel).toContainText('Every row is decided');
  await expect(panel.locator('[data-decide-row="R-0016"]')).toContainText('Left out of Jira. Reason: Welcome kit stays with the print vendor');
  const s = await getJson(`/api/projects/${key}/register`);
  expect(s.counts.undecided).toBe(0);
  expect(s.counts.excluded).toBe(1);
  // put back undoes a decision
  await page.getByTestId('put-back-R-0018').click();
  await expect(panel).toContainText('1 row needs a decision');
  await page.getByTestId('move-to-R-0018').selectOption('2.1');
  await page.getByTestId('move-R-0018').click();
  await expect(panel).toContainText('Every row is decided');
  await page.context().close();
});

test('a bulk change on a register changed meanwhile is refused, reloaded and said; the selection stays for a second press', async ({ browser }) => {
  const page = await open(browser, 'author', registerUrl(key, 'rows'));
  await page.getByLabel('Select R-0057').check();
  // someone else changes the register after the page was read
  const c = await api('author');
  const s = await (await c.get(`/api/projects/${key}/register`)).json();
  const r = await c.post(`/api/projects/${key}/register/rows/solution`, { data: { ids: ['R-0001'], solution: 'Dev', rev: s.rev } });
  expect(r.ok()).toBeTruthy();
  await c.dispose();
  await page.getByTestId('bulk-config').click();
  await expect(page.getByTestId('rows-notice')).toContainText('The register changed after you opened this page. Nothing was changed.');
  await expect(page.getByTestId('rows-notice')).toContainText('Your selection is kept');
  await expect(page.getByTestId('rows-bulk')).toContainText('1 row selected.');
  await page.getByTestId('bulk-config').click();
  await expect(page.getByTestId('rows-notice')).toContainText('Solution set to Config on 1 row.');
  expect((await getJson(`/api/projects/${key}/register/rows/R-0057`)).row.solutionText).toBe('Config');
  await page.context().close();
});

test('a viewer sees every write control disabled, with the reason', async ({ browser }) => {
  const page = await open(browser, 'viewer', registerUrl(key, 'rows'));
  // selecting rows is only for the bulk Solution change, so the tick boxes are disabled with the reason, not offered
  await expect(page.getByLabel('Select R-0001')).toBeDisabled();
  await expect(page.getByTestId('rows-select-page')).toBeDisabled();
  await expect(page.getByTestId('rows-select-why')).toContainText('Only an author or an admin can change this.');
  await page.locator('tr[data-row="R-0001"]').focus();
  await page.keyboard.press(' ');
  await expect(page.getByLabel('Select R-0001')).not.toBeChecked();
  await expect(page.getByTestId('bulk-dev')).toHaveCount(0);
  await page.locator('.rr-descoped-fold').click();
  await expect(page.getByTestId('put-back-R-0016')).toBeDisabled();
  await page.goto(registerUrl(key, 'setup'));
  await expect(page.getByTestId('setup-active')).toBeVisible();
  for (const b of ['setup-change-mapping', 'setup-upload', 'setup-remove']) await expect(page.getByTestId(b)).toBeDisabled();
  await page.context().close();
});

test('keyboard only: through the tree, into the table, select with Space, open with Enter, close with Escape', async ({ browser }) => {
  const page = await open(browser, 'author', registerUrl(key, 'rows'));
  await expect(page.getByRole('tree')).toBeVisible();
  // Tab from the top of the page until the tree has focus
  await page.locator('body').focus();
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.getAttribute('role') === 'treeitem')) break;
  }
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('data-cap', '1');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('data-cap', '1.1');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-cap="1.1"]')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('data-cap', '1.1.1');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('data-cap', '1.1');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rows-capability-chip')).toContainText('Capability 1.1');
  const total = (await getJson(`/api/projects/${key}/register/rows?capability=1.1&limit=1`)).total;
  await expect(page.locator('tbody tr[data-row]')).toHaveCount(total);

  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => !!document.activeElement?.matches('tr[data-row]'))) break;
  }
  const first = page.locator('tr[data-row]:focus');
  await expect(first).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  const second = await page.locator('tr[data-row]:focus').getAttribute('data-row');
  await page.keyboard.press('Space');
  await expect(page.locator(`tr[data-row="${second}"]`)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('rows-announce')).toContainText(`${second} selected.`);
  await expect(page.getByTestId('rows-bulk')).toContainText('1 row selected.');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('row-requirement')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText(second!);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator(`tr[data-row="${second}"]`)).toBeFocused();
  await page.context().close();
});

test('Change the mapping opens the kept workbook again; Discard leaves the register as it was', async ({ browser }) => {
  const page = await open(browser, 'author', registerUrl(key, 'setup'));
  await page.getByTestId('setup-change-mapping').click();
  await expect(page.getByTestId('setup-pending')).toBeVisible();
  await expect(page.getByTestId('setup-replacement')).toContainText(`${REGISTER_COUNTS.rows} rows stay`);
  await expect(page.getByTestId('setup-import')).toHaveText('Replace the register');
  // without the requirement column, import is off and the page says why
  await page.getByTestId('setup-col-requirement').selectOption('');
  await expect(page.getByTestId('setup-import')).toBeDisabled();
  await expect(page.getByTestId('setup-block-reason')).toContainText('Choose the column that holds Final Requirement first');
  await page.getByTestId('setup-discard').click();
  await expect(page.getByTestId('setup-active')).toBeVisible();
  const s = await getJson(`/api/projects/${key}/register`);
  expect(s.pending).toBeNull();
  expect(s.counts.rows).toBe(REGISTER_COUNTS.rows);
  expect(s.mapping.columns.requirement).toBeTruthy();
  await page.context().close();
});

test('an admin removes a register after a dialog that says what goes', async ({ browser }) => {
  const k = await registerProject({ name: 'Register to remove' });
  const author = await open(browser, 'author', registerUrl(k, 'setup'));
  await expect(author.getByTestId('setup-remove')).toBeDisabled();
  await author.context().close();
  const page = await open(browser, 'admin', registerUrl(k, 'setup'));
  await page.getByTestId('setup-remove').click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText(`${REGISTER_COUNTS.rows} register rows`);
  await expect(dlg).toContainText('This cannot be undone');
  await page.getByTestId('remove-confirm').click();
  await expect(page.getByText('This project has no requirements register')).toBeVisible();
  const s = await getJson(`/api/projects/${k}/register`);
  expect(s.hasRegister).toBe(false);
  await page.context().close();
});

test('replacing with a write-back copy says, where the person decides, which keys are read and which dismissals come back', async ({ browser }, info) => {
  const k = await registerProject({ name: 'Replace with write-back' });
  const author = await api('author');
  let dismissedRow = '';
  try {
    // dismiss one warning, so editing a cell of its row in the copy makes it come back
    const check = await (await author.get(`/api/projects/${k}/register/check`)).json() as { open: { key: string; dismissible: boolean; rowIds: string[] }[] };
    const f = check.open.find((x) => x.dismissible && x.rowIds.length > 0)!;
    dismissedRow = f.rowIds[0];
    const d = await author.post(`/api/projects/${k}/register/check/dismiss`, { data: { key: f.key, reason: 'Two different letters' } });
    expect(d.ok(), await d.text()).toBeTruthy();
  } finally { await author.dispose(); }
  const viewer = await api('viewer');
  const dl = await viewer.get(`/api/projects/${k}/register/writeback.xlsx`);
  expect(dl.ok()).toBeTruthy();
  const summary = await (await viewer.get(`/api/projects/${k}/register`)).json() as { mapping: { headerRow: number; columns: Record<string, number> } };
  const rowNo = async (id: string) => ((await (await viewer.get(`/api/projects/${k}/register/rows/${id}`)).json()) as { row: { rowNo: number } }).row.rowNo;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await dl.body() as never);
  const ws = wb.getWorksheet('Register')!;
  let jira = 0;
  ws.getRow(summary.mapping.headerRow).eachCell((c, n) => { if (String(c.value) === 'Jira key') jira = n; });
  ws.getCell(await rowNo('R-0001'), jira).value = 'VCDP-101'; // read on the replacement
  ws.getCell(await rowNo('R-0002'), jira).value = 'vcdp 102'; // not a Jira key: refused
  const other = summary.mapping.columns.notes ?? summary.mapping.columns.techItem ?? summary.mapping.columns.futureMap;
  expect(other, 'a mapped column besides the requirement').toBeTruthy();
  ws.getCell(await rowNo(dismissedRow), other).value = 'A note typed in the copy.';
  await viewer.dispose();
  const file = info.outputPath('register-with-forge-changes.xlsx');
  writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
  const up = await uploadFile(k, '/register/import', file);
  expect(up.status, JSON.stringify(up.json).slice(0, 300)).toBe(201);

  const page = await open(browser, 'author', registerUrl(k, 'setup'), { width: 1024, height: 900 });
  const card = page.getByTestId('setup-replacement');
  await expect(card.getByTestId('setup-repl-writeback')).toHaveText('This file is a copy of the register that Document Forge wrote back. The Feature and Solution cells Forge wrote become the sheet\'s own cells.');
  await expect(card.getByTestId('setup-repl-keys')).toContainText('Jira keys: 1 key read from the file will be recorded');
  await expect(card.getByTestId('setup-repl-keys')).toContainText('1 line is refused');
  await expect(card.getByTestId('setup-repl-keys')).toContainText('Record Jira keys on Set up is the way for the rest');
  await expect(card.getByTestId('setup-repl-lapsing')).toContainText('1 dismissed warning on 1 row will come back on Check');
  await expect(card.getByTestId('setup-repl-lapsing')).toContainText('The acknowledgement of the warnings will be asked for again.');
  // said once: the list at the top leaves these sentences to the card
  await expect(page.getByText('will open again after the replacement')).toHaveCount(0);
  await page.getByTestId('setup-import').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('setup-repl-keys')).toContainText('1 key read from the file will be recorded');
  await expect(dialog.getByTestId('setup-repl-lapsing')).toContainText('will come back on Check');
  await dialog.getByTestId('replace-confirm').click();
  await expect(page.getByTestId('setup-active')).toBeVisible();
  const c = await api('viewer');
  try {
    expect(((await (await c.get(`/api/projects/${k}/register/rows/R-0001`)).json()) as { row: { jiraKey: string } }).row.jiraKey).toBe('VCDP-101');
    expect(((await (await c.get(`/api/projects/${k}/register/rows/R-0002`)).json()) as { row: { jiraKey: string } }).row.jiraKey).toBe('');
  } finally { await c.dispose(); }
  await page.context().close();
});
