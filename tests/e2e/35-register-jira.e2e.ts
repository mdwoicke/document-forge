// Register > Jira file on a new register project: the downloads off with the reason while the gate blocks, the errors
// fixed and the warnings acknowledged through the Check routes, then the tree in five levels, the CSV downloaded with
// the requirement word for word, the Excel file opened with its five sheets, the profile saved with Parent Epic as a
// label and a sub-task moved by keyboard, the synced warning and its tick, shared Jira mode (an author may not switch
// it off, an admin may, with a confirmation) and a viewer who sees the profile read only but may still download.
// Makes its own project through the API (register-helpers.ts); does not need 02-pipeline.
import { test, expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGISTER_FILE, api, confirmRegister, createProject, registerUrl, signInAs, uploadRegister, type Role } from './register-helpers.ts';

test.describe.configure({ mode: 'serial' });

let key = '';

const getJson = async (path: string, as: Role = 'viewer'): Promise<any> => {
  const c = await api(as);
  const r = await c.get(path);
  expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
  const out = await r.json();
  await c.dispose();
  return out;
};
const post = async (path: string, data: unknown, as: Role = 'author'): Promise<any> => {
  const c = await api(as);
  const r = await c.post(path, { data });
  expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  const out = await r.json();
  await c.dispose();
  return out;
};
const check = () => getJson(`/api/projects/${key}/register/check`);
const state = () => getJson(`/api/projects/${key}/register/jira`);
const said = (page: Page) => page.getByTestId('rj-announce');

async function openTab(page: Page, role: Role) {
  await signInAs(page, role);
  await page.goto(registerUrl(key, 'jira'));
  await expect(page.getByTestId('register-jira')).toBeVisible();
  await expect(page.getByTestId('rj-tree')).toBeVisible();
}

/**
 * The synthetic workbook with its one blank requirement (R-0012) filled in. A blank requirement cannot be fixed or left
 * out in Document Forge (the register is word for word), only in the workbook, so this spec imports the corrected copy.
 */
async function correctedWorkbook(): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(REGISTER_FILE) as unknown as ArrayBuffer);
  let filled = 0;
  for (const ws of wb.worksheets) {
    let col = 0; let notes = 0; let head = 0;
    ws.eachRow((row, n) => {
      if (!col) {
        row.eachCell((c, i) => { const v = String(c.value ?? '').trim(); if (v === 'Final Requirement') col = i; if (v === 'Notes') notes = i; });
        if (col) head = n;
        return;
      }
      if (n <= head || !notes) return;
      const req = String(row.getCell(col).value ?? '').trim();
      const note = String(row.getCell(notes).value ?? '').trim();
      if (!req && note.length > 40) { row.getCell(col).value = 'The system shall keep each member\'s preferred language for letters.'; filled++; }
    });
  }
  expect(filled, 'the blank requirement row was found').toBe(1);
  const out = join(mkdtempSync(join(tmpdir(), 'forge-35-')), 'requirements-register.xlsx');
  await wb.xlsx.writeFile(out);
  return out;
}

test.beforeAll(async () => {
  key = await createProject('Dental register Jira e2e');
  await uploadRegister(key, { file: await correctedWorkbook() });
  await confirmRegister(key);
});

test('while the gate blocks, both downloads are off and say why; shared Jira mode is on', async ({ page }) => {
  await openTab(page, 'author');
  await expect(page.getByTestId('register-gate')).toHaveAttribute('data-state', 'blocked');
  await expect(page.getByTestId('rj-download-csv')).toBeDisabled();
  await expect(page.getByTestId('rj-download-xlsx')).toBeDisabled();
  await expect(page.getByTestId('rj-download-reason')).toContainText('error');
  await expect(page.getByTestId('rj-shared-state')).toHaveText('On');
  await expect(page.getByTestId('rj-shared-sentence')).toContainText('nothing is pushed to Jira');
  await expect(page.getByTestId('rj-profile-state')).toHaveText('Default, not saved yet');
  // The preview waits for the check too, with the reasons; rows the file would leave out are named with links.
  await expect(page.getByTestId('rj-preview-blocked')).toContainText('The preview appears when the check passes.');
  await expect(page.getByTestId('rj-preview-table')).toHaveCount(0);
  const refused = page.getByTestId('rj-left-out').locator('li.refused').first();
  await expect(refused).toContainText('the file is refused until this is fixed');
  await expect(refused.getByRole('link').first()).toHaveAttribute('href', new RegExp(`^#/p/${key}/register/rows/R-\\d{4}$`));
  // The API refuses too, and says so.
  const c = await api('author');
  const r = await c.get(`/api/projects/${key}/register/jira/export?format=csv`);
  expect(r.status()).toBe(409);
  const pv = await c.get(`/api/projects/${key}/register/jira/rows?offset=0&limit=5`);
  expect(pv.status()).toBe(409);
  expect((await pv.json()).error.detail.refusals.map((x: any) => x.code)).toContain('left-out');
  await c.dispose();
});

test('after the errors are fixed and the warnings acknowledged, the tree shows five levels with counts', async ({ page }) => {
  // Fix through the Check routes, re-reading rev after each write.
  let r = await check();
  await post(`/api/projects/${key}/register/rows/normalise-solution`, { rev: r.rev });
  r = await check();
  for (const f of r.open.filter((x: any) => x.rule === 'solution-unknown')) {
    r = await check();
    await post(`/api/projects/${key}/register/rows/solution`, { fromText: f.fix?.fromText ?? '', solution: 'Dev', rev: r.rev });
  }
  // Rows under a descoped capability are left out of Jira (a person's decision); rows with no usable capability move.
  r = await check();
  const errs = r.open.filter((f: any) => f.severity === 'error');
  const undecided = [...new Set(errs.filter((f: any) => f.rule === 'descoped-undecided').flatMap((f: any) => f.rowIds as string[]))];
  if (undecided.length) await post(`/api/projects/${key}/register/rows/decision`, { ids: undecided, action: 'exclude', rev: r.rev });
  r = await check();
  const misplaced = [...new Set(r.open.filter((f: any) => f.severity === 'error').flatMap((f: any) => f.rowIds as string[]))];
  if (misplaced.length) await post(`/api/projects/${key}/register/rows/decision`, { ids: misplaced, action: 'move', capability: '2.1', rev: r.rev });
  r = await check();
  expect(r.gate.errors).toBe(0);
  if (r.gate.state === 'needs-acknowledging') await post(`/api/projects/${key}/register/check/acknowledge`, { warningsHash: r.gate.warningsHash }, 'reviewer');

  const s = await state();
  expect(s.refusals).toEqual([]);
  await openTab(page, 'author');
  await expect(page.getByTestId('register-gate')).not.toHaveAttribute('data-state', 'blocked');
  for (const [id, n] of [['initiative', s.counts.initiatives], ['parent-epic', s.counts.parentEpics], ['epic', s.counts.epics], ['story', s.counts.stories], ['subtask', s.counts.subtasks]] as const) {
    await expect(page.getByTestId(`rj-level-${id}`)).toHaveAttribute('data-count', String(n));
  }
  expect(s.counts.parentEpics).toBe(3);
  expect(s.counts.epics).toBe(8);
  await expect(page.getByTestId('rj-left-out')).toContainText("left out by a person's decision");
  await expect(page.getByTestId('rj-left-out').locator('li.refused')).toHaveCount(0);
  await expect(page.getByTestId('rj-preview-blocked')).toHaveCount(0);
  await expect(page.getByTestId('rj-download-csv')).toBeEnabled();
  // The preview pages the exact file rows, parent first.
  await expect(page.getByTestId('rj-page-label')).toContainText(`of ${s.issues.toLocaleString('en-GB')}`);
  await expect(page.getByTestId('rj-preview-table').locator('tbody tr').first()).toHaveAttribute('data-kind', 'initiative');
  // Every JQL line has a copy button.
  await expect(page.getByTestId('rj-jql').getByRole('button', { name: /Copy the JQL for/ })).toHaveCount(s.jql.filter((l: any) => l.jql).length);
});

test('Download CSV gives the file with the requirement word for word; Download Excel has the five sheets', async ({ page }) => {
  await openTab(page, 'author');
  const [csvDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('rj-download-csv').click()]);
  expect(csvDl.suggestedFilename()).toBe(`${key.toLowerCase()}-register-jira.csv`);
  const csv = readFileSync(await csvDl.path(), 'utf8').replace(/^\uFEFF/, '');
  expect(csv.split('\n')[0]).toMatch(/^"?Issue ID"?,"?Issue Type"?,"?Summary"?,"?Description"?,"?Parent"?/);
  const row1 = await getJson(`/api/projects/${key}/register/rows/R-0001`);
  const req = (row1.row ?? row1).requirement as string;
  expect(csv).toContain(req.slice(0, 40));
  await expect(said(page)).toContainText('Downloaded');

  const [xlDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('rj-download-xlsx').click()]);
  expect(xlDl.suggestedFilename()).toBe(`${key.toLowerCase()}-register-jira.xlsx`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(await xlDl.path()) as unknown as ArrayBuffer);
  expect(wb.worksheets.map((w) => w.name)).toEqual(['Issues', 'Import guide', 'Ready JQL', 'Hierarchy check', 'Register text']);
});

test('save the profile with Parent Epic as a label and a sub-task moved by keyboard; the tree follows', async ({ page }) => {
  await openTab(page, 'author');
  await page.getByTestId('rj-parent-epic-mode').getByLabel('As a label').check();
  await expect(page.getByTestId('rj-profile-dirty')).toBeVisible();
  await expect(page.getByTestId('rj-download-csv')).toBeDisabled();
  const dev = page.getByTestId('rj-subtasks-dev');
  const first = await dev.locator('[data-name-at="0"]').inputValue();
  const second = await dev.locator('[data-name-at="1"]').inputValue();
  await dev.getByRole('button', { name: `Move ${first} down` }).focus();
  await page.keyboard.press('Enter');
  await expect(said(page)).toContainText(`${first} moved to position 2`);
  await expect(dev.locator('[data-name-at="0"]')).toHaveValue(second);
  // Focus stays with the moved item.
  await expect(page.locator(':focus')).toHaveAttribute('data-at', '1');
  await page.getByTestId('rj-profile-save').click();
  await expect(said(page)).toContainText('Profile saved');
  await expect(page.getByTestId('rj-profile-state')).toContainText('Saved');
  await expect(page.getByTestId('rj-level-parent-epic')).toHaveAttribute('data-label', 'true');
  await expect(page.getByTestId('rj-level-parent-epic')).toContainText('as a label');
  const s = await state();
  expect(s.profile.parentEpic.mode).toBe('label');
  expect(s.profile.subtasks.dev.slice(0, 2)).toEqual([second, first]);
});

test('a synced type warns and the download waits for the tick', async ({ page }) => {
  await openTab(page, 'author');
  await page.getByTestId('rj-synced-types').fill('Epic');
  await page.getByTestId('rj-profile-save').click();
  await expect(said(page)).toContainText('Profile saved');
  await expect(page.getByTestId('rj-synced-warning')).toContainText('Epic (8)');
  await expect(page.getByTestId('rj-download-csv')).toBeDisabled();
  await page.getByTestId('rj-synced-ok').check();
  await expect(page.getByTestId('rj-download-csv')).toBeEnabled();
  // Back to the default for the next steps.
  await page.getByTestId('rj-profile-reset').click();
  await expect(page.getByTestId('rj-profile-state')).toHaveText('Default, not saved yet');
});

test('shared Jira mode: an author may not switch it off; an admin may, after a confirmation; an author switches it on', async ({ page }) => {
  await openTab(page, 'author');
  await expect(page.getByTestId('rj-shared-toggle')).toBeDisabled();
  await signInAs(page, 'admin');
  await page.reload();
  await page.getByTestId('rj-shared-toggle').click();
  await expect(page.getByRole('dialog')).toContainText('allows the direct push to Jira');
  await page.getByTestId('rj-shared-off-confirm').click();
  await expect(page.getByTestId('rj-shared-state')).toHaveText('Off');
  await expect(said(page)).toContainText('Shared Jira mode is off');
  await signInAs(page, 'author');
  await page.reload();
  await page.getByTestId('rj-shared-toggle').click();
  await expect(page.getByTestId('rj-shared-state')).toHaveText('On');
  // The team label: a space is refused before saving; a good one is saved.
  await page.getByTestId('rj-team-label').fill('team dental');
  await expect(page.getByTestId('rj-team-save')).toBeDisabled();
  await page.getByTestId('rj-team-label').fill('team-dental-e2e');
  await page.getByTestId('rj-team-save').click();
  await expect(said(page)).toContainText('Team label saved: team-dental-e2e');
  const s = await state();
  expect(s.mode.teamLabel).toBe('team-dental-e2e');
});

test('a viewer sees the profile read only with the reason, and may still download', async ({ page }) => {
  await openTab(page, 'viewer');
  await expect(page.getByTestId('rj-profile-form')).toHaveAttribute('disabled', '');
  await expect(page.getByTestId('rj-project-key')).toBeDisabled();
  await expect(page.getByTestId('rj-add-btn-dev')).toBeDisabled();
  await expect(page.getByTestId('rj-profile-save')).toBeDisabled();
  await expect(page.getByTestId('rj-shared-toggle')).toBeDisabled();
  await expect(page.getByTestId('rj-team-label')).toBeDisabled();
  await expect(page.getByTestId('rj-profile')).toContainText('viewer');
  await expect(page.getByTestId('rj-download-csv')).toBeEnabled();
});
