import { describe, it, expect } from 'vitest';
import { parseFile, inferHeading, splitNumber, UnsupportedFormatError, NO_PDF_TEXT_WARNING, formatFor } from './parse.ts';
import type { ParsedBlock } from './parse.ts';
import * as fx from './test-fixtures.ts';

const headings = (b: ParsedBlock[]) => b.filter((x) => x.type === 'heading') as Extract<ParsedBlock, { type: 'heading' }>[];

describe('docx', () => {
  it('reads headings with numbers, paragraphs, lists, tables and requirement ids', async () => {
    const doc = await parseFile(await fx.brdDocx(), 'Eligibility BRD.docx');
    expect(doc.format).toBe('docx');
    const hs = headings(doc.blocks);
    const elig = hs.find((h) => h.text === '2.1 Eligibility')!;
    expect(elig).toMatchObject({ level: 2, number: '2.1' });
    expect(hs.find((h) => h.text === '1. Introduction')).toMatchObject({ level: 1, number: '1' });
    // a plain paragraph that is a numbered heading is inferred as one
    expect(hs.find((h) => h.text === '3.2 Error Handling')).toMatchObject({ number: '3.2', level: 2 });
    const para = doc.blocks.find((b) => b.type === 'paragraph' && b.text.startsWith('BR-014')) as Extract<ParsedBlock, { type: 'paragraph' }>;
    expect(para.reqId).toBe('BR-014');
    expect(para.text).toContain('Northwind Schools, over SFTP.');
    const items = doc.blocks.filter((b) => b.type === 'list-item');
    expect(items.map((i) => i.type === 'list-item' && i.text)).toEqual(['Enrollment Operations Lead', 'Employer Group Account Manager']);
    const table = doc.blocks.find((b) => b.type === 'table') as Extract<ParsedBlock, { type: 'table' }>;
    expect(table.headers).toEqual(['Req ID', 'Requirement', 'Priority']);
    expect(table.rows[1]).toEqual(['BR-016', 'Send an acknowledgement within 2 hours.', 'Should']);
  });
});

describe('pdf', () => {
  it('infers numbered, ALL CAPS and Title Case headings and joins wrapped lines', async () => {
    const buf = await fx.pdf([
      'ELIGIBILITY INTAKE OVERVIEW',
      '1. Introduction',
      'Bluefen Valley Health Plan receives a daily eligibility file from each employer group. The file is loaded into the Ledgerline platform and every record is validated against the layout before it is accepted.',
      '2.1 File Receipt',
      'Acknowledgement Rules',
      'An acknowledgement is sent within two hours.',
    ]);
    const doc = await parseFile(buf, 'intake.pdf');
    const hs = headings(doc.blocks);
    expect(hs.map((h) => [h.text, h.level, h.number])).toEqual([
      ['ELIGIBILITY INTAKE OVERVIEW', 1, undefined],
      ['1. Introduction', 1, '1'],
      ['2.1 File Receipt', 2, '2.1'],
      ['Acknowledgement Rules', 2, undefined],
    ]);
    const p = doc.blocks.find((b) => b.type === 'paragraph' && b.text.startsWith('Bluefen'));
    expect(p && p.type === 'paragraph' && p.text).toMatch(/validated against the layout before it is accepted\.$/);
    expect(doc.warnings).toEqual([]);
  });

  it('warns when a PDF has no text', async () => {
    const doc = await parseFile(await fx.emptyPdf(), 'scan.pdf');
    expect(doc.blocks).toEqual([]);
    expect(doc.warnings).toContain(NO_PDF_TEXT_WARNING);
  });
});

describe('xlsx', () => {
  it('reads every sheet, first row as headers, and notes sheet names', async () => {
    const doc = await parseFile(await fx.requirementsXlsx(), 'reqs.xlsx');
    expect(doc.sheets).toEqual(['Requirements', 'Notes', 'Empty']);
    const tables = doc.blocks.filter((b) => b.type === 'table') as Extract<ParsedBlock, { type: 'table' }>[];
    expect(tables).toHaveLength(2);
    expect(tables[0].headers).toEqual(['Capability #', 'Requirement Description', 'Priority']);
    expect(tables[0].sheet).toBe('Requirements');
    expect(tables[0].rows.map((r) => r[0])).toEqual(['2', '2.1', '2.2', '2.3']);
    expect(tables[0].rows[3][1]).toBe('Send an acknowledgement');
    expect(doc.warnings.some((w) => w.includes('"Empty" is empty'))).toBe(true);
  });
});

describe('csv, md, txt', () => {
  it('csv is one table with quoted cells', async () => {
    const doc = await parseFile(Buffer.from(fx.LAYOUT_CSV), 'layout.csv');
    const t = doc.blocks[0] as Extract<ParsedBlock, { type: 'table' }>;
    expect(t.headers[0]).toBe('Field Name');
    expect(t.rows[0][5]).toBe('Always "D" for detail');
    expect(t.rows).toHaveLength(4);
  });

  it('markdown headings, lists, pipe tables and paragraphs', async () => {
    const doc = await parseFile(Buffer.from(fx.FRD_MD), 'frd.md');
    const hs = headings(doc.blocks);
    expect(hs[0]).toMatchObject({ level: 1, text: 'Functional Requirements Document' });
    expect(hs[1]).toMatchObject({ level: 2, number: '3.1' });
    const items = doc.blocks.filter((b) => b.type === 'list-item');
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ ordered: true, text: 'The system shall poll the inbound folder every 15 minutes.' });
    const t = doc.blocks.find((b) => b.type === 'table') as Extract<ParsedBlock, { type: 'table' }>;
    expect(t.rows[0]).toEqual(['FR-001', 'The system shall log every file received.', 'Must']);
  });

  it('txt uses blank lines between paragraphs and finds headings and bullets', async () => {
    const doc = await parseFile(Buffer.from(fx.MEETING_TXT), 'notes.txt');
    expect(headings(doc.blocks).map((h) => h.text)).toEqual(['Eligibility Intake Working Session', 'Agenda', 'Action Items']);
    expect(doc.blocks.filter((b) => b.type === 'list-item')).toHaveLength(4);
  });
});

describe('diagrams', () => {
  for (const [name, make] of [['plain', fx.drawioPlain], ['compressed', fx.drawioCompressed]] as const) {
    it(`draw.io ${name}: shapes with HTML stripped and edges as connectsTo`, async () => {
      const doc = await parseFile(Buffer.from(make()), 'current-state.drawio');
      const shapes = doc.blocks.filter((b) => b.type === 'shape') as Extract<ParsedBlock, { type: 'shape' }>[];
      expect(shapes.map((s) => s.text)).toEqual(['Receive eligibility file', 'Validate layout', 'Load to Ledgerline platform']);
      expect(shapes[0].connectsTo).toEqual(['Validate layout']);
      expect(shapes[1].connectsTo).toEqual(['Load to Ledgerline platform (valid)']);
      expect(doc.sheets).toEqual(['Current State']);
    });
  }

  it('draw.io file that is a bare mxGraphModel', async () => {
    const doc = await parseFile(Buffer.from(fx.DRAWIO_MODEL), 'flow.drawio');
    expect(doc.blocks.filter((b) => b.type === 'shape')).toHaveLength(3);
  });

  it('vsdx: shape text, nested shapes and Connects', async () => {
    const doc = await parseFile(await fx.minimalVsdx(), 'as-is.vsdx');
    const shapes = doc.blocks.filter((b) => b.type === 'shape') as Extract<ParsedBlock, { type: 'shape' }>[];
    expect(shapes.map((s) => s.text)).toEqual(['Employer sends file', 'Intake team', 'Key records by hand']);
    expect(shapes[0].connectsTo).toEqual(['Key records by hand (Connector label)']);
    expect(doc.sheets).toEqual(['As-Is Intake']);
  });
});

describe('helpers', () => {
  it('rejects unknown extensions with a clear error', async () => {
    await expect(parseFile(Buffer.from('x'), 'notes.pages')).rejects.toBeInstanceOf(UnsupportedFormatError);
    await expect(parseFile(Buffer.from('x'), 'notes.pages')).rejects.toThrow(/cannot read/);
    expect(formatFor('A.DOCX')).toBe('docx');
    expect(formatFor('noext')).toBeUndefined();
  });

  it('inferHeading is strict about prose', () => {
    expect(inferHeading('2.1 Eligibility')).toMatchObject({ level: 2, number: '2.1' });
    expect(inferHeading('2.1.3 Trailer Record Rules')).toMatchObject({ level: 3 });
    expect(inferHeading('1. The system shall load the file.')).toBeUndefined();
    expect(inferHeading('3 business days are allowed')).toBeUndefined();
    expect(inferHeading('2026 Plan Year Changes')).toBeUndefined();
    expect(inferHeading('Acknowledgement Rules')).toBeUndefined(); // title case only when allowed
    expect(inferHeading('Acknowledgement Rules', { allowTitleCase: true })).toMatchObject({ level: 2 });
    expect(splitNumber('Section 4.2 Interfaces')).toEqual({ number: '4.2', title: 'Interfaces' });
  });
});
