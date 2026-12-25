// Tests for the check as Excel (lint-export.ts, design 4.3): the file opened again with exceljs, sheets and header,
// frozen header and filters, every cell a string, hostile requirement text guarded and otherwise intact.
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { hostileRows, registerFixture, seedRegister } from './fixture.ts';
import { loadCapabilities, loadRows } from './store.ts';
import { checkRegister } from './lint-store.ts';
import { FINDINGS_HEADER, checkWorkbook, findingLines } from './lint-export.ts';

const NOW = new Date('2026-12-20T12:00:00Z');

async function open(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}

describe('the check as Excel', () => {
  it('has the two sheets, the header, a frozen header row, filters, and only string cells', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      const check = checkRegister(fx.ctx.db, fx.pid);
      const rows = loadRows(fx.ctx.db, fx.pid);
      const caps = loadCapabilities(fx.ctx.db, fx.pid);
      const wb = await open(await checkWorkbook(check, rows, caps, { projectKey: fx.key, projectName: 'Dental register', now: NOW }));
      expect(wb.worksheets.map((w) => w.name)).toEqual(['Findings', 'How to read this']);
      const ws = wb.getWorksheet('Findings')!;
      expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual([...FINDINGS_HEADER]);
      expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect(ws.autoFilter).toBeTruthy();
      const lines = findingLines(check, rows, caps);
      expect(ws.rowCount).toBe(lines.length + 1);
      ws.eachRow((r) => r.eachCell((c) => { expect(typeof c.value).toBe('string'); expect(c.type).not.toBe(ExcelJS.ValueType.Formula); }));
      // A near-duplicate has one line per row; the person-name line never holds the name in its message.
      const dupLines = lines.filter((l) => l.values[0] === 'Near-duplicates');
      expect(dupLines.length).toBe(6);
      const pn = lines.find((l) => l.values[0] === "A person's name in a data column")!;
      expect(pn.values[6]).not.toMatch(/Marisol|Okafor/);
      expect(pn.values[2]).toBe('R-0038');
      const how = wb.getWorksheet('How to read this')!;
      expect(String(how.getCell('A3').value)).toMatch(/2026-12-20/);
    } finally { fx.close(); }
  });

  it('guards hostile rows and keeps their text intact', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid, { hostile: true });
      const rows = loadRows(fx.ctx.db, fx.pid);
      const check = checkRegister(fx.ctx.db, fx.pid);
      // Dismiss nothing; every hostile row is named by some finding (new-for-new or another rule), so it has a line.
      const wb = await open(await checkWorkbook(check, rows, loadCapabilities(fx.ctx.db, fx.pid), { projectKey: fx.key, projectName: '=cmd|bad', now: NOW }));
      const ws = wb.getWorksheet('Findings')!;
      const textById = new Map<string, string>();
      ws.eachRow((r, i) => { if (i > 1) textById.set(String(r.getCell(3).value), String(r.getCell(8).value)); });
      const hostileTexts = new Set(hostileRows().map((h) => h.requirement));
      let checked = 0;
      for (const r of rows) {
        const cellText = textById.get(r.id);
        if (cellText === undefined) continue;
        const stored = r.requirement;
        if (/^[\s]*[=+\-@]|^[\t\r]/.test(stored)) {
          expect(cellText.startsWith("'")).toBe(true);
          expect(cellText.slice(1)).toBe(stored);
        } else if (stored.length <= 32767) {
          expect(cellText).toBe(stored);
        }
        if ([...hostileTexts].some((h) => h.replace(/\r\n?/g, '\n').trim() === stored)) checked++;
      }
      // Every hostile row is stored (trimmed as documented), named by a finding and written guarded and intact.
      const stored = new Set(rows.map((r) => r.requirement));
      for (const h of hostileRows()) expect(stored.has(h.requirement.replace(/\r\n?/g, '\n').trim()), h.name).toBe(true);
      expect(checked).toBe(hostileRows().length);
      const starts = ['=HYPERLINK', '+1 the claim', '-2 days', '@SUM', '=1+1 after a tab'];
      for (const s of starts) expect([...textById.values()].some((v) => v.startsWith(`'${s}`))).toBe(true);
      ws.eachRow((r) => r.eachCell((c) => { expect(typeof c.value).toBe('string'); expect(String(c.value)).not.toMatch(/^[=+\-@\t\r]/); }));
      const how = wb.getWorksheet('How to read this')!;
      expect(String(how.getCell('A2').value)).toMatch(/^Project: /);
    } finally { fx.close(); }
  });
});
