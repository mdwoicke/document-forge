import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { extractText } from 'unpdf';
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import { fitTable, helveticaMeasure, tokens, isMatrix, brokenWords } from './layout.ts';
import { compactRefs, cleanRefs, ownId, prepareTable, sourcesNote, listSourcesNote, pageSizeOf } from './common.ts';
import { exportPdf } from './pdf.ts';
import { exportDocx } from './docx.ts';
import { exportXlsx } from './xlsx.ts';
import ExcelJS from 'exceljs';
import { sampleModel } from './sample-model.ts';

const measure = helveticaMeasure(1);
const fitOpts = { portrait: 483, landscape: 680, sizes: [8, 7.5, 7, 6.5], pad: 3, measure };
const opts = { projectName: 'Provider Directory', projectKey: 'VPDF' };

const raid: DocBlock = {
  id: 't:raid', t: 'table', columns: ['ID', 'Type', 'Title', 'Description', 'Probability', 'Impact', 'Mitigation', 'Owner', 'Status'],
  rows: Array.from({ length: 12 }, (_, i) => ({
    cells: [`RSK-${String(i + 1).padStart(2, '0')}`, 'Risk', 'Credentialing feed may arrive late', 'The credentialing feed from the provider network may arrive after the weekly cut-off, so the directory shows stale specialties for a week.', 'Medium', 'High', 'Agree a cut-off with the network and alert on a missing file.', 'Credentialing Manager', 'Open'],
    refs: [`RSK-${String(i + 1).padStart(2, '0')}`],
  })),
};

const raci: DocBlock = {
  id: 't:raci', t: 'table',
  columns: ['Activity', 'Business Sponsor', 'Compliance Officer', 'Product Owner', 'Project Manager', 'Credentialing Manager', 'Integration Lead', 'Enrollment Operations Manager', 'Information Security Officer', 'IT Director', 'QA Lead', 'Data Steward', 'Network Manager', 'Provider Relations Lead'],
  rows: Array.from({ length: 10 }, (_, i) => ({ cells: [`Activity ${i + 1}: Build the directory feed`, 'A', 'C', 'R', 'I', 'C', 'R', '', 'C', 'I', 'R', '', 'I', 'C'] })),
};

function model(blocks: DocBlock[]): DocModel {
  return { ...sampleModel(), blocks };
}

describe('column widths', () => {
  it('never makes a column narrower than its longest word or id', () => {
    const t = prepareTable(raid as Extract<DocBlock, { t: 'table' }>);
    const fit = fitTable(t, fitOpts);
    expect(fit.ok).toBe(true);
    t.columns.forEach((c, i) => {
      const words = [...tokens(c).map((w) => measure(w, fit.size, true)), ...t.rows.flatMap((r) => tokens(r.cells[i]).map((w) => measure(w, fit.size, false)))];
      expect(fit.widths[i] - 6, c).toBeGreaterThanOrEqual(Math.max(...words) - 0.01);
    });
    expect(brokenWords(t, fit, fitOpts)).toBe(0);
    expect(Math.round(fit.widths.reduce((a, b) => a + b, 0))).toBe(fit.landscape ? 680 : 483);
    // the long description gets the most room
    expect(fit.widths[3]).toBe(Math.max(...fit.widths));
  });

  it('puts tables with many columns on a landscape page and turns the headers of a matrix', () => {
    const t = prepareTable(raci as Extract<DocBlock, { t: 'table' }>);
    expect(t.wide).toBe(true);
    expect(isMatrix(t)).toBe(true);
    const fit = fitTable(t, fitOpts);
    expect(fit.landscape).toBe(true);
    expect(fit.rotate.filter(Boolean).length).toBe(13);
    expect(fit.ok).toBe(true);
  });

  it('honours the wide hint on a narrow table', () => {
    const t = prepareTable({ ...(raid as Extract<DocBlock, { t: 'table' }>), columns: ['A', 'B'], rows: [{ cells: ['x', 'y'] }], wide: true });
    expect(fitTable(t, fitOpts).landscape).toBe(true);
  });
});

describe('source references', () => {
  it('drops section ids, own ids and ids shown in the text, and shortens long lists', () => {
    expect(cleanRefs(['SEC-tech-spec-06', 'REQ-001', 'REQ-001', 'CMP-02'], ['As REQ-001 says'])).toEqual(['CMP-02']);
    expect(compactRefs(['CMP-01', 'CMP-02', 'CMP-03', 'CMP-04', 'CMP-07'])).toBe('CMP-01 to CMP-04, CMP-07');
    expect(compactRefs(['A-1', 'B-3', 'C-5', 'D-7', 'E-9', 'F-11', 'G-13', 'H-15'])).toBe('A-1, B-3, C-5, D-7, E-9 and 3 more');
    expect(ownId('Q-14 (assumption)')).toBe('Q-14');
    expect(sourcesNote(['SEC-raid-01'])).toBe('');
    expect(listSourcesNote({ id: 'l', t: 'list', items: [{ text: 'Check REQ-003', refs: ['REQ-003'] }, { text: 'b', refs: ['REQ-004'] }] })).toBe('Sources: [REQ-004]');
  });

  it('leaves out a Sources column that would only repeat each row id', () => {
    const t = prepareTable({ id: 't', t: 'table', columns: ['ID', 'Direction'], rows: [{ cells: ['IF-01', 'Inbound'], refs: ['IF-01', 'SEC-icd-02'] }] });
    expect(t.columns).toEqual(['ID', 'Direction']);
    const u = prepareTable({ id: 't', t: 'table', columns: ['ID', 'Days'], units: [null, 'days'], rows: [{ cells: ['IF-01', '5'], refs: ['IF-01', 'REQ-009'] }] });
    expect(u.columns).toEqual(['ID', 'Days', 'Sources']);
    expect(u.rows[0].cells).toEqual(['IF-01', '5 days', 'REQ-009']);
  });
});

describe('page size', () => {
  it('is US Letter unless A4 is asked for', () => {
    expect(pageSizeOf({ projectName: 'x', projectKey: 'x' })).toBe(process.env.FORGE_PAGE_SIZE?.toLowerCase() === 'a4' ? 'A4' : 'Letter');
    expect(pageSizeOf({ projectName: 'x', projectKey: 'x', pageSize: 'A4' })).toBe('A4');
  });
});

describe('PDF layout', () => {
  it('uses a landscape page for a wide table, keeps its heading with it, and has bookmarks', async () => {
    const filler: DocBlock[] = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, t: 'p', text: 'Filler text that takes a few lines of the page so the heading lands near the foot of it. '.repeat(3) }));
    const buf = await exportPdf(model([
      { id: 'h0', t: 'h', level: 1, text: 'Roles' }, ...filler,
      { id: 'h1', t: 'h', level: 1, text: 'Risks' }, raid,
      { id: 'h2', t: 'h', level: 1, text: 'RACI matrix' }, raci,
      { id: 'h3', t: 'h', level: 1, text: 'Notes' }, { id: 'p9', t: 'p', text: 'Back on a portrait page.' },
    ]), opts);
    const raw = buf.toString('latin1');
    expect(raw).toContain('/Outlines');
    expect(raw).toMatch(/\/MediaBox \[0 0 612 792\]/);
    expect(raw).toMatch(/\/MediaBox \[0 0 792 612\]/);
    const { text } = await extractText(new Uint8Array(buf), { mergePages: false });
    const raciPage = text.findIndex((t, i) => i > 1 && t.includes('RACI matrix'));
    expect(text[raciPage]).toContain('Activity 1');
    const risks = text.findIndex((t, i) => i > 1 && t.includes('Risks'));
    expect(text[risks]).toContain('RSK-01');
    expect(text[risks]).toContain('Probability');      // whole, not "Proba bility"
  });

  it('writes lists with hanging bullets and one sources note, without a stray dash', async () => {
    const buf = await exportPdf(model([{ id: 'l', t: 'list', items: [{ text: 'Group set up', assumption: true, refs: ['REQ-001'] }, { text: 'File sent', refs: ['REQ-002'] }] }]), opts);
    const { text } = await extractText(new Uint8Array(buf), { mergePages: false });
    const body = text.slice(2).join('\n');
    expect(body).toContain('Assumption: Group set up');
    expect(body).not.toContain('Assumption: -');
    expect(body.match(/Sources:/g)?.length).toBe(1);
  });
});

describe('Word layout', () => {
  it('gives a wide table its own landscape section with fixed widths, repeating headers and rows kept whole', async () => {
    const buf = await exportDocx(model([{ id: 'h1', t: 'h', level: 1, text: 'Risks' }, raid, { id: 'h2', t: 'h', level: 1, text: 'RACI' }, raci, { id: 'h3', t: 'h', level: 1, text: 'End' }]), opts);
    const xml = await (await JSZip.loadAsync(buf)).file('word/document.xml')!.async('string');
    const sizes = [...xml.matchAll(/<w:pgSz[^>]*>/g)].map((m) => m[0]);
    expect(sizes.some((s) => s.includes('landscape'))).toBe(true);
    expect(sizes.some((s) => !s.includes('landscape'))).toBe(true);
    expect(xml).toContain('<w:tblHeader/>');
    expect(xml).toContain('<w:cantSplit/>');
    expect(xml).toContain('w:type="fixed"');
    expect(xml).toContain('btLr');                               // turned matrix headers
    const grid = [...xml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    expect(new Set(grid).size).toBeGreaterThan(3);                // weighted, not equal, columns
    expect(xml).toMatch(/PAGEREF _Toc\d+ \\h<\/w:instrText><w:fldChar w:fldCharType="separate"\/><w:t[^>]*>\d+</);
  });
});

describe('short documents', () => {
  it('put a title block on page one, with no cover or contents page, in PDF and Word', async () => {
    const m: DocModel = { ...model([{ id: 'h', t: 'h', level: 1, text: 'Stage progress' }, { id: 'p', t: 'p', text: 'Seven of eleven stages are approved.' }]), type: 'status-report', title: 'Status Report' };
    const pdf = await exportPdf(m, opts);
    const { text, totalPages } = await extractText(new Uint8Array(pdf), { mergePages: false });
    expect(totalPages).toBe(1);
    expect(text[0]).toContain('Status Report');
    expect(text[0]).toContain('Stage progress');
    expect(text[0]).not.toContain('Contents');
    const xml = await (await JSZip.loadAsync(await exportDocx(m, opts))).file('word/document.xml')!.async('string');
    expect(xml).not.toContain('TOC \\h');
    expect(xml).not.toContain('<w:titlePg/>');
    expect(xml).toContain('Stage progress');
  });
});

describe('Excel-only columns', () => {
  it('adds the extra columns to the sheet but not to the pages', async () => {
    const t = { id: 't', t: 'table' as const, columns: ['ID', 'Title'], rows: [{ cells: ['TC-1', 'Load a file'] }, { cells: ['TC-2', 'Reject a file'] }], xlsxExtra: { columns: ['Expected result'], byId: { 'TC-2': ['Rejected'], 'TC-1': ['Loaded'] } } };
    const m = model([{ id: 'h', t: 'h', level: 1, text: 'Cases' }, t]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await exportXlsx(m, opts)) as unknown as ArrayBuffer);
    const ws = wb.worksheets[1];
    expect(ws.getRow(1).values).toEqual([undefined, 'ID', 'Title', 'Expected result']);
    expect(ws.getCell('C3').value).toBe('Rejected');
    const pdf = await extractText(new Uint8Array(await exportPdf(m, opts)), { mergePages: true });
    expect(pdf.text).not.toContain('Expected result');
  });
});

describe('layout cache', () => {
  it('reuses a Word layout whether or not the same day is given as an option', async () => {
    const { exportDoc } = await import('./index.ts');
    const m = { ...sampleModel(), title: 'Cache check' };
    const a = await exportDoc(m, 'docx', { projectName: 'P', projectKey: 'K' });
    const b = await exportDoc(m, 'docx', { projectName: 'P', projectKey: 'K', date: `${m.generatedAt.slice(0, 10)}T09:00:00.000Z` });
    expect(b.buffer).toBe(a.buffer);
  });
});

describe('round 2 fixes', () => {
  it('draws a callout carrying a status in that status colour, labelled Status', async () => {
    const m = model([{ id: 'c', t: 'callout', tone: 'risk', text: 'Overall: Amber. Two decisions are late.' }, { id: 'g', t: 'callout', tone: 'info', text: 'All good.', rag: 'green' }]);
    const xml = await (await JSZip.loadAsync(await exportDocx(m, opts))).file('word/document.xml')!.async('string');
    expect(xml).toContain('w:fill="FEF3C7"');
    expect(xml).toContain('w:fill="F0FDF4"');
    expect(xml).not.toContain('Risk: ');
    const { text } = await extractText(new Uint8Array(await exportPdf(m, opts)), { mergePages: true });
    expect(text).toContain('Status:');
  });

  it('does not print a row or section id as its own source', async () => {
    const m = model([{ id: 'h', t: 'h', level: 2, text: 'TC-0069 Load a file' }, { id: 'p', t: 'p', text: 'Steps follow.', refs: ['TC-0069'] }]);
    const { text } = await extractText(new Uint8Array(await exportPdf(m, opts)), { mergePages: true });
    expect(text).not.toContain('Sources: [TC-0069]');
  });

  it('numbers a long list without the numbers running into the text', async () => {
    const items = Array.from({ length: 120 }, (_, n) => ({ text: `Item ${n + 1}` }));
    const { text } = await extractText(new Uint8Array(await exportPdf(model([{ id: 'l', t: 'list', ordered: true, items }]), opts)), { mergePages: true });
    expect(text).toMatch(/120\.\s+Item 120/);
  });

  it('keeps any plain number a number in Excel, whatever the column is called', async () => {
    const m = model([{ id: 'h', t: 'h', level: 1, text: 'Fields' }, { id: 't', t: 'table', columns: ['ID', 'Length', 'Start'], rows: [{ cells: ['DE-001', '36', '1'] }, { cells: ['DE-002', '12', 'n/a'] }] }]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await exportXlsx(m, opts)) as unknown as ArrayBuffer);
    const ws = wb.worksheets[1];
    expect(ws.getCell('B2').value).toBe(36);
    expect(ws.getCell('C2').value).toBe(1);
    expect(ws.getCell('C3').value).toBe('n/a');
    expect(ws.getCell('A2').value).toBe('DE-001');
  });
});
