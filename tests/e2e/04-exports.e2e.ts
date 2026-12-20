// Downloads: a document export from its deep link, the Jira CSV with the hierarchy columns, and the
// automation project.
import { test, expect, type Download } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

/** RFC 4180: quoted cells may hold commas, doubled quotes and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ''));
}

async function bytes(d: Download) { const p = await d.path(); return { size: statSync(p).size, head: readFileSync(p).subarray(0, 4), text: () => readFileSync(p, 'utf8') }; }

test('the tech spec opens from its own link and exports as a Word file', async ({ page }) => {
  await page.goto(`/#/p/${KEY}/documents/tech-spec`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/spec/i);
  await expect(page.getByRole('navigation', { name: /contents/i }).or(page.locator('.toc, .doc-toc')).first()).toBeVisible();
  await page.getByRole('button', { name: /^Export/ }).first().click();
  const dl = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Word/ }).click();
  const f = await bytes(await dl);
  expect((await dl).suggestedFilename()).toMatch(/\.docx$/);
  expect(f.size).toBeGreaterThan(5_000);
  expect(f.head.subarray(0, 2).toString()).toBe('PK');
});

test('the Jira CSV keeps the hierarchy: Issue ID, Issue Type and Parent columns, parents first', async ({ page }) => {
  await openScreen(page, 'jira');
  // Green when there is nothing to read, amber "Passes with N warnings." when there is (the sample has tests linked to no story).
  await expect(page.getByText(/^(Passes with \d+ warnings?\.|The file passes the hierarchy checks\.)$/)).toBeVisible();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const csv = (await bytes(await dl)).text().replace(/^﻿/, '');
  const [head, ...rows] = parseCsv(csv);
  const cols = head.map((c) => c.trim());
  for (const c of ['Issue ID', 'Issue Type', 'Summary', 'Parent']) expect(cols).toContain(c);
  const iId = cols.indexOf('Issue ID'); const iParent = cols.indexOf('Parent');
  const seen = new Set<string>();
  let withParent = 0;
  for (const cells of rows) {
    expect(cells).toHaveLength(cols.length);
    if (cells[iParent]) { expect(seen.has(cells[iParent]), `parent ${cells[iParent]} listed before ${cells[iId]}`).toBeTruthy(); withParent++; }
    seen.add(cells[iId]);
  }
  expect(withParent).toBeGreaterThan(10);
});

test('the automation project downloads as a zip', async ({ page }) => {
  await openScreen(page, 'automation');
  await expect(page.getByText(/files?/i).first()).toBeVisible();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download project/ }).click();
  const f = await bytes(await dl);
  expect(f.size).toBeGreaterThan(5_000);
  expect(f.head.subarray(0, 2).toString()).toBe('PK');
});
