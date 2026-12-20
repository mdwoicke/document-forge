// Share packs in the exporters: the opening page, reply tables a reply import can read back, the running header and
// footer, and the Excel workbook with only the answer cells unlocked.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { extractText } from 'unpdf';
import { exportDoc, INTERNAL_LINE } from './index.ts';
import { questionsPack, assumptionsPack, decisionsPack, longQuestionsPack, PACK_OPTS } from './pack-fixture.ts';
import { replyRoles, replyWidths, refPieces, longDate, shortDate, isReplyTable, replyLandscape } from './pack.ts';
import { helveticaMeasure } from './layout.ts';
import { README_REF_ROW } from './pack-xlsx.ts';

const text = (xml: string) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
const rowsOf = (tbl: string) => [...tbl.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((m) => [...m[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => c[0]));
const tables = (doc: string) => [...doc.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map((m) => m[0]);

async function docxXml(model: ReturnType<typeof questionsPack>, pageSize = 'Letter') {
  const r = await exportDoc(model, 'docx', { ...PACK_OPTS, pageSize });
  const zip = await JSZip.loadAsync(r.buffer);
  const read = (re: RegExp) => Promise.all(Object.keys(zip.files).filter((f) => re.test(f)).map((f) => zip.file(f)!.async('string')));
  return { doc: await zip.file('word/document.xml')!.async('string'), headers: await read(/word\/header\d*\.xml/), footers: await read(/word\/footer\d*\.xml/), core: await zip.file('docProps/core.xml')!.async('string'), settings: await zip.file('word/settings.xml')!.async('string') };
}

describe('pack helpers', () => {
  it('formats dates from their calendar parts, whatever the time zone', () => {
    expect(longDate('2027-01-15')).toBe('Friday, 15 January 2027');
    expect(shortDate('2027-01-15T00:00:00Z')).toBe('Fri 15 Jan 2027');
    expect(longDate('soon')).toBe('soon');
  });

  it('gives each reply column a role, the choice column tick boxes even when listed as an answer column', () => {
    const t = assumptionsPack().blocks.find(isReplyTable)!;
    expect(replyRoles(t)).toEqual(['ref', 'text', 'choice', 'answer']);
    expect(replyRoles({ ...t, reply: { ...t.reply, answerColumns: [2, 3] } })).toEqual(['ref', 'text', 'choice', 'answer']);
    const flagged = { ...t, columns: ['Ref', 'Blocking', 'Q', 'A'], rows: [{ cells: ['Q-1', 'Yes', 'x', ''] }, { cells: ['Q-2', 'No', 'y', ''] }], reply: { refColumn: 0, answerColumns: [3] } };
    expect(replyRoles(flagged)).toEqual(['ref', 'flag', 'text', 'answer']);
  });

  it('never breaks a ref inside an id: the ref column fits it whole or breaks only after a slash', () => {
    expect(refPieces('REQ-011/REQ-106')).toEqual(['REQ-011/', 'REQ-106']);
    const t = decisionsPack().blocks.find(isReplyTable)!;
    const wide = { ...t, rows: [{ cells: ['REQ-011/REQ-106', 'x', '', ''] }, ...t.rows] };
    const measure = helveticaMeasure(1);
    const w = replyWidths(wide, 680, measure, 9.5, 6);
    expect(w[0] - 12).toBeGreaterThanOrEqual(measure('REQ-011/REQ-106', 10, true));
    expect(w.reduce((a, x) => a + x, 0)).toBeCloseTo(680, 3);
    expect(w[3]).toBeGreaterThan(w[0] * 1.5); // the answer column gets real room
  });

  it('puts a wide reply table on landscape pages', () => {
    const t = questionsPack().blocks.find(isReplyTable)!;
    expect(replyLandscape(t)).toBe(false);
    expect(replyLandscape({ ...t, wide: true })).toBe(true);
  });
});

describe('pack Word export', () => {
  it('opens with the letter page, has no contents page and no internal line, and carries the ref in its properties', async () => {
    const { doc, core, settings } = await docxXml(questionsPack());
    const all = text(doc);
    expect(all).toContain('Prepared for Enrollment Operations Manager');
    expect(all).toContain('REPLY BY');
    expect(all).toContain('15 January 2027');
    expect(all).toContain('WHAT WE NEED FROM YOU');
    expect(all).toContain('HOW TO REPLY');
    expect(all).not.toContain(INTERNAL_LINE);
    expect(doc).not.toContain('TOC \\h');
    expect(core).toContain('ELIG-PK-007');
    expect(settings).not.toContain('updateFields'); // no "update fields?" question on open
  });

  it('keeps each reply table a plain table: one row per item, one cell per column, the ref exact, the answer cell empty', async () => {
    const model = questionsPack();
    const t = model.blocks.find(isReplyTable)!;
    const { doc } = await docxXml(model);
    const tbl = tables(doc).find((x) => text(x).includes('Q-01'))!;
    const rows = rowsOf(tbl);
    expect(rows).toHaveLength(t.rows.length + 1);
    expect(tbl).toContain('<w:tblHeader/>');
    expect(tbl.match(/<w:cantSplit\/>/g)).toHaveLength(t.rows.length + 1); // no item is split across pages
    rows.forEach((cells) => expect(cells).toHaveLength(t.columns.length));
    rows.slice(1).forEach((cells, k) => {
      expect(text(cells[0])).toBe(t.rows[k].cells[0]);
      expect(text(cells[3])).toBe('');
      expect(cells[3]).toContain('<w:p>'); // empty paragraphs to type in
    });
    expect(text(rows[1][1])).toContain('BLOCKING');
  });

  it('draws tick boxes as Word check-box controls named after each choice', async () => {
    const { doc } = await docxXml(assumptionsPack());
    const tbl = tables(doc).find((x) => text(x).includes('A-01'))!;
    const choice = rowsOf(tbl)[1][2];
    expect(choice).toContain('<w14:checkbox>');
    expect(choice).toContain('<w:alias w:val="Confirm"/>');
    expect(choice).toContain('<w:alias w:val="Correct"/>');
    expect(choice).toContain('w14:checked w14:val="0"');
  });

  it('puts the ref, title and reply-by date in the header and page n of m in the footer', async () => {
    const { headers, footers } = await docxXml(questionsPack(), 'A4');
    expect(headers.some((h) => h.includes('ELIG-PK-007') && h.includes('Reply by Fri 15 Jan 2027'))).toBe(true);
    expect(footers.some((f) => f.includes('PAGE') && f.includes('NUMPAGES') && f.includes('Prepared for'))).toBe(true);
  });

  it('puts a wide pack on landscape pages after a portrait opening', async () => {
    const m = questionsPack();
    const wide = { ...m, blocks: m.blocks.map((b) => (b.t === 'table' ? { ...b, wide: true } : b)) };
    const { doc } = await docxXml(wide);
    expect(doc).toContain('w:orient="landscape"');
    expect(doc).not.toMatch(/<w:br w:type="page"\/>[\s\S]*w:orient="landscape"[\s\S]*<w:br w:type="page"\/>/);
  });
});

describe('pack PDF export', () => {
  it('opens with the letter page and runs the ref, reply-by date and page n of m on every page', async () => {
    for (const pageSize of ['Letter', 'A4']) {
      const r = await exportDoc(longQuestionsPack(), 'pdf', { ...PACK_OPTS, pageSize });
      const { totalPages, text: pages } = await extractText(new Uint8Array(r.buffer), { mergePages: false });
      expect(totalPages).toBeGreaterThanOrEqual(3);
      expect(pages[0]).toContain('15 January 2027');
      expect(pages[0]).toContain('Prepared for Enrollment Operations Manager');
      expect(pages[0]).not.toContain('Contents');
      expect(pages[0]).not.toContain(INTERNAL_LINE);
      for (let i = 1; i < totalPages; i++) {
        expect(pages[i]).toContain('ELIG-PK-007');
        expect(pages[i]).toContain('Reply by Fri 15 Jan 2027');
        expect(pages[i]).toContain(`Page ${i + 1} of ${totalPages}`);
      }
      expect(pages.join('\n')).toContain('Q-18');
    }
  });
});

describe('pack Excel export', () => {
  it('has a Read me sheet with the ref in B5, and reply sheets whose answer cells alone are unlocked', async () => {
    const model = assumptionsPack();
    const r = await exportDoc(model, 'xlsx', PACK_OPTS);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Read me', 'Assumptions']);
    const readMe = wb.getWorksheet('Read me')!;
    expect(readMe.getCell(`B${README_REF_ROW}`).value).toBe('ELIG-PK-008');
    expect(readMe.getCell(`A${README_REF_ROW}`).value).toBe('Reference');
    const ws = wb.getWorksheet('Assumptions')!;
    const t = model.blocks.find(isReplyTable)!;
    expect((ws.getRow(1).values as unknown[]).slice(1, t.columns.length + 1)).toEqual(t.columns);
    t.rows.forEach((row, k) => {
      const r2 = ws.getRow(k + 2);
      expect(r2.getCell(1).value).toBe(row.cells[0]);
      expect(r2.getCell(1).protection?.locked).not.toBe(false);
      expect(r2.getCell(3).protection?.locked).toBe(false);
      expect(r2.getCell(4).protection?.locked).toBe(false);
      expect(r2.getCell(3).dataValidation?.formulae).toEqual(['"Confirm,Correct"']);
    });
    expect((ws as unknown as { sheetProtection: { sheet: boolean; hashValue?: string } }).sheetProtection.sheet).toBe(true);
    expect((ws as unknown as { sheetProtection: { hashValue?: string } }).sheetProtection.hashValue).toBeUndefined(); // no password
  });
});
