// The raw cell reader (design 3.1 and 11): what a cell's text is, strike, merged cells, formulas, hidden rows, CRLF and
// control characters as Excel stores them, odd layouts, a 5,000 row sheet in budget, and files that are not workbooks.
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readWorkbook, unpackedSize, WorkbookError, type RawSheet } from './workbook.ts';
import { detect, parseWithMapping } from './importer.ts';
import { largeWorkbookBytes, registerWorkbookBytes, REGISTER_ROWS } from './fixture.ts';

async function bytesOf(build: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const cell = (s: RawSheet, row: number, col: number) => s.rows.find((r) => r.rowNo === row)?.cells.get(col);

/** Replaces text inside the workbook's XML parts, for what exceljs itself never writes (raw CR, _x000D_, char refs). */
async function patchXml(buf: Buffer, from: string, to: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  let hit = false;
  for (const name of Object.keys(zip.files).filter((n) => n.endsWith('.xml'))) {
    const xml = await zip.file(name)!.async('string');
    if (xml.includes(from)) { zip.file(name, xml.split(from).join(to)); hit = true; }
  }
  if (!hit) throw new Error(`${from} not found in the workbook XML`);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('cell text', () => {
  it('reads strings, numbers, booleans, dates, hyperlinks, formulas and errors as design 3.1 says', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      const s = w.addWorksheet('S');
      s.getCell('A1').value = '  kept as stored  ';
      s.getCell('A2').value = 2.1;
      s.getCell('A3').value = 0.1 + 0.2;
      s.getCell('A4').value = true;
      s.getCell('A5').value = new Date('2027-01-02T00:00:00Z');
      s.getCell('A6').value = { text: 'FL-01 file', hyperlink: 'https://files.example.test/FL-01.drawio' };
      s.getCell('A7').value = { formula: 'A2*2', result: 4.2 };
      s.getCell('A8').value = { formula: 'B1', result: 'text result' };
      s.getCell('A9').value = { error: '#N/A' } as never;
      s.getCell('A10').value = '=1+1';
      s.getCell('A11').value = 42;
    }));
    const s = wb.sheets[0];
    expect(cell(s, 1, 1)).toMatchObject({ text: '  kept as stored  ', flags: [] });
    expect(cell(s, 2, 1)!.text).toBe('2.1');
    expect(cell(s, 3, 1)!.text).toBe('0.3');
    expect(cell(s, 4, 1)!.text).toBe('TRUE');
    expect(cell(s, 5, 1)!.text).toBe('2027-01-02');
    expect(cell(s, 6, 1)).toMatchObject({ text: 'FL-01 file', link: 'https://files.example.test/FL-01.drawio', flags: ['hyperlink'] });
    expect(cell(s, 7, 1)).toMatchObject({ text: '4.2', flags: ['formula'] });
    expect(cell(s, 8, 1)).toMatchObject({ text: 'text result', flags: ['formula'] });
    expect(cell(s, 9, 1)).toMatchObject({ text: '', flags: ['error'] });
    expect(cell(s, 10, 1)).toMatchObject({ text: '=1+1', flags: [] }); // a string that looks like a formula is a string
    expect(cell(s, 11, 1)!.text).toBe('42');
  });

  it('joins rich text runs and tells struck, partly struck and plain apart', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      const s = w.addWorksheet('S');
      s.getCell('A1').value = { richText: [{ text: 'Referral authorisation' }, { text: ' and appeals', font: { strike: true } }] };
      s.getCell('A2').value = { richText: [{ text: 'All', font: { strike: true } }, { text: ' ' }, { text: 'struck', font: { strike: true } }] };
      s.getCell('A3').value = 'Whole cell'; s.getCell('A3').font = { strike: true };
      s.getCell('A4').value = { richText: [{ text: 'plain ' }, { text: 'runs' }] };
      s.getCell('A5').value = '2.3'; s.getCell('A5').font = { strike: true };
    }));
    const s = wb.sheets[0];
    expect(cell(s, 1, 1)).toMatchObject({ text: 'Referral authorisation and appeals', strike: 'part', flags: ['partly-struck'] });
    expect(cell(s, 2, 1)).toMatchObject({ text: 'All struck', strike: 'all', flags: ['struck'] }); // the blank run does not count
    expect(cell(s, 3, 1)).toMatchObject({ strike: 'all', flags: ['struck'] });
    expect(cell(s, 4, 1)).toMatchObject({ text: 'plain runs', strike: 'none', flags: [] });
    expect(cell(s, 5, 1)!.strike).toBe('all');
  });

  it('reads a merged cell from its master only', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      const s = w.addWorksheet('S');
      s.mergeCells('B1:B3'); s.getCell('B1').value = 'Merged capability';
      s.mergeCells('C5:D5'); s.getCell('C5').value = 'Across';
      s.getCell('A2').value = 'x'; s.getCell('A3').value = 'y'; s.getCell('A5').value = 'z';
    }));
    const s = wb.sheets[0];
    expect(cell(s, 1, 2)).toMatchObject({ text: 'Merged capability', flags: ['merged'] });
    expect(cell(s, 2, 2)).toMatchObject({ text: '', flags: ['merged'] });
    expect(cell(s, 3, 2)).toMatchObject({ text: '', flags: ['merged'] });
    expect(cell(s, 5, 4)).toMatchObject({ text: '', flags: ['merged'] });
  });

  it('flags hidden rows and hidden sheets and still reads them', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      const s = w.addWorksheet('S');
      s.getCell('A1').value = 'shown'; s.getCell('A2').value = 'hidden row'; s.getRow(2).hidden = true;
      const h = w.addWorksheet('H'); h.state = 'hidden'; h.getCell('A1').value = 'in a hidden sheet';
    }));
    expect(wb.sheets[0].rows.map((r) => r.hidden)).toEqual([false, true]);
    expect(wb.sheets[1]).toMatchObject({ name: 'H', hidden: true });
  });

  it('keeps CRLF, lone CR, _x000D_ and control characters for the trimming to handle', async () => {
    let buf = await bytesOf((w) => { const s = w.addWorksheet('S'); s.getCell('A1').value = 'MARKA'; s.getCell('A2').value = 'MARKB'; s.getCell('A3').value = 'MARKC'; });
    buf = await patchXml(buf, 'MARKA', 'one&#13;&#10;two&#13;three');
    buf = await patchXml(buf, 'MARKB', 'escaped_x000D_\nline');
    buf = await patchXml(buf, 'MARKC', 'tab&#9;kept');
    const s = (await readWorkbook(buf)).sheets[0];
    expect(cell(s, 1, 1)!.text).toBe('one\r\ntwo\rthree');
    expect(cell(s, 2, 1)!.text).toMatch(/^escaped(_x000D_|\r)\nline$/);
    expect(cell(s, 3, 1)!.text).toBe('tab\tkept');
  });
});

describe('layouts', () => {
  it('reads the synthetic register with every sheet and column found', async () => {
    const wb = await readWorkbook(await registerWorkbookBytes());
    const d = detect(wb);
    expect(d.found).toBe(true);
    expect(d.mapping).toMatchObject({ registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: 'Flow Inventory', headerRow: 3, capabilityNumberColumn: 1 });
    expect(d.mapping.columns).toEqual({ capability: 1, blueprint: 2, source: 3, requirement: 4, solution: 5, futureMap: 6, techItem: 7, feature: 8, newForNew: 9, notes: 10 });
    const p = parseWithMapping(wb, d.mapping);
    expect(p.rows).toHaveLength(REGISTER_ROWS.length);
    expect(p.counts).toEqual({ rowsRead: 62, blankSkipped: 1, repeatedHeaders: 0, capabilityNumbersAsNumbers: 0, hidden: 0, capabilities: 30, descoped: 4, partlyStruck: 1, flows: 8 });
    expect(p.problems).toEqual([]);
  });

  it('finds a header on row 5, uses the first of duplicate headers and says so', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      const s = w.addWorksheet('Requirements');
      s.getCell('A1').value = 'Title'; s.getCell('A3').value = 'Notes about the sheet';
      s.getRow(5).values = ['Final Requirement', 'Solution', 'Notes', 'Solution', 'Owner'];
      s.getRow(6).values = ['The system shall do one thing.', 'Dev', '', 'Config', 'Someone'];
      s.getRow(8).values = ['The system shall do another thing.', 'config'];
    }));
    const d = detect(wb);
    expect(d.mapping).toMatchObject({ registerSheet: 'Requirements', headerRow: 5, capabilitySheet: null, flowSheet: null });
    expect(d.mapping.columns).toEqual({ requirement: 1, solution: 2, notes: 3 });
    const p = parseWithMapping(wb, d.mapping);
    expect(p.rows.map((r) => [r.rowNo, r.cells.solution])).toEqual([[6, 'Dev'], [8, 'config']]);
    expect(p.counts.blankSkipped).toBe(1);
    expect(p.problems.join(' ')).toMatch(/2 columns are headed like Solution \(B, D\); only column B is read/);
    expect(p.problems.join(' ')).toMatch(/No capability map is chosen/);
    expect(p.rows.every((r) => r.capabilityNo === null)).toBe(true);
  });

  it('copes with an empty sheet and a workbook whose register has no known header', async () => {
    const empty = await readWorkbook(await bytesOf((w) => { w.addWorksheet('Empty'); }));
    expect(empty.sheets).toEqual([{ name: 'Empty', hidden: false, rows: [], columns: 0 }]);
    expect(detect(empty)).toMatchObject({ found: false, mapping: { registerSheet: 'Empty', columns: {} } });
    const odd = await readWorkbook(await bytesOf((w) => { w.addWorksheet('Data').getRow(1).values = ['Thing', 'Other']; }));
    const d = detect(odd);
    expect(d.found).toBe(false);
    expect(parseWithMapping(odd, d.mapping).problems.join(' ')).toMatch(/No column is chosen for Final Requirement/);
  });

  it('finds a capability map by its numbers when the sheet has another name', async () => {
    const wb = await readWorkbook(await bytesOf((w) => {
      w.addWorksheet('Reg').getRow(1).values = ['Capability Blueprint', 'Final Requirement'];
      w.getWorksheet('Reg')!.getRow(2).values = ['2.1 Thing', 'Text'];
      const m = w.addWorksheet('Tree');
      m.getRow(1).values = ['', 'Id', 'Name'];
      for (const [i, n] of ['2', '2.1', '2.1.1', '3'].entries()) m.getRow(i + 2).values = ['', n, `Node ${n}`];
    }));
    const d = detect(wb);
    expect(d.mapping).toMatchObject({ capabilitySheet: 'Tree', capabilityNumberColumn: 2 });
    expect(parseWithMapping(wb, d.mapping).capabilities.map((c) => c.number)).toEqual(['2', '2.1', '2.1.1', '3']);
  });
});

describe('size and refusals', () => {
  it('reads and parses a 5,000 row register within 10 seconds', async () => {
    const bytes = await largeWorkbookBytes(5000);
    const t0 = performance.now();
    const wb = await readWorkbook(bytes);
    const p = parseWithMapping(wb, detect(wb).mapping);
    const ms = performance.now() - t0;
    expect(p.rows).toHaveLength(5000);
    console.log(`[reqregister] read and parse of 5,000 rows: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(10_000);
  }, 60_000);

  it('refuses a file that is not a workbook, a zip that is not a workbook, and a zip that would unpack too far', async () => {
    await expect(readWorkbook(Buffer.from('Final Requirement,Solution\nText,Dev\n'))).rejects.toThrow(WorkbookError);
    await expect(readWorkbook(Buffer.from('Final Requirement,Solution\nText,Dev\n'))).rejects.toThrow(/not an Excel workbook/);
    const zip = new JSZip(); zip.file('hello.txt', 'not a workbook');
    const notXlsx = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    await expect(readWorkbook(notXlsx)).rejects.toThrow(/could not be read as an Excel workbook/);
    // a central directory that claims a huge unpacked size is refused before anything is unpacked
    const real = await registerWorkbookBytes();
    expect(unpackedSize(real)).toBeGreaterThan(real.length);
    const bomb = Buffer.from(real);
    const eocd = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const cd = bomb.readUInt32LE(eocd + 16);
    bomb.writeUInt32LE(0xf0000000, cd + 24);
    expect(unpackedSize(bomb)).toBeGreaterThan(400 * 1024 * 1024);
    await expect(readWorkbook(bomb)).rejects.toThrow(/would unpack to more than 400 MB/);
  });
});
