import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { extractText } from 'unpdf';
import { XMLParser } from 'fast-xml-parser';
import type { FlowData, GraphNode } from '../../../shared/types.ts';
import { exportDoc, exportFileName, flowsToDrawio, INTERNAL_LINE } from './index.ts';
import { slugAnchor } from './md.ts';
import { sampleModel, SAMPLE_H1 } from './sample-model.ts';
import { eligibilityFixture, PROJECT_ID } from '../docs/fixture.ts';

const fx = eligibilityFixture();
const flow = fx.repo.node<FlowData>(PROJECT_ID, 'FLW-01')! as GraphNode<FlowData>;
const opts = { projectName: 'Eligibility File Intake', projectKey: 'ELIG', flows: [flow] };

describe('exportFileName', () => {
  it('builds a safe <key>-<title>-v<n> name', () => {
    expect(exportFileName(sampleModel(), 'ELIG', 'docx')).toBe('ELIG-Technical-Specification-v3.docx');
    expect(exportFileName({ ...sampleModel(), title: 'RAID / Log: "x"' }, 'EL G', 'pdf', 7)).toBe('EL-G-RAID-Log-x-v7.pdf');
  });
});

describe('docx export', () => {
  it('has a title page, a filled TOC field with page numbers and links, headings, header and Page X of Y footer', async () => {
    const r = await exportDoc(sampleModel(), 'docx', opts);
    expect(r.mime).toContain('wordprocessingml');
    const zip = await JSZip.loadAsync(r.buffer);
    const doc = await zip.file('word/document.xml')!.async('string');
    expect(doc).toMatch(/<w:instrText[^>]*>TOC \\h \\o &quot;1-3&quot;/);
    for (const h of SAMPLE_H1) expect(doc).toContain(h);
    expect(doc).toContain(INTERNAL_LINE);
    expect(doc).toContain('w:anchor="_Toc1"');            // TOC entries are hyperlinks
    expect(doc).toMatch(/PAGEREF _Toc1 \\h<\/w:instrText><w:fldChar w:fldCharType="separate"\/><w:t[^>]*>\d+</); // with page numbers
    expect(doc).toContain('w:val="Heading1"');
    expect(doc).toContain('w:val="Heading3"');
    expect(doc).toContain('<w:tblHeader/>');
    expect(doc).toContain('w:fill="FDDCA5"'); // assumptions are shaded amber
    expect(doc).toContain('D97706');                        // amber question box
    expect(doc).toContain('Sources: [REQ-001, REQ-002]');
    expect(doc).not.toContain('Diagram source (Mermaid)');      // the source is not printed in the body
    expect(doc).toContain('<w:numPr>');                          // real list numbering, not typed bullets
    expect(doc).toContain('w:type="fixed"');                     // fixed table layout with weighted column widths
    expect(doc).toContain('Steps of FLW-01');                // step table added after the flow diagram
    const settings = await zip.file('word/settings.xml')!.async('string');
    expect(settings).toContain('updateFields');
    const footers = await Promise.all(Object.keys(zip.files).filter((f) => /word\/footer\d*\.xml/.test(f)).map((f) => zip.file(f)!.async('string')));
    expect(footers.some((f) => f.includes('PAGE') && f.includes('NUMPAGES'))).toBe(true);
    const headers = await Promise.all(Object.keys(zip.files).filter((f) => /word\/header\d*\.xml/.test(f)).map((f) => zip.file(f)!.async('string')));
    expect(headers.some((h) => h.includes('Technical Specification'))).toBe(true);
  });
});

describe('pdf export', () => {
  it('has a contents page listing every heading with the page it is really on', async () => {
    const r = await exportDoc(sampleModel(), 'pdf', opts);
    expect(r.buffer.subarray(0, 4).toString()).toBe('%PDF');
    const { totalPages, text } = await extractText(new Uint8Array(r.buffer), { mergePages: false });
    expect(totalPages).toBeGreaterThanOrEqual(5);
    const contents = text[1];
    expect(contents).toContain('Contents');
    for (const h of SAMPLE_H1) {
      const m = new RegExp(`${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ .]*?(\\d+)`).exec(contents);
      expect(m, `contents lists ${h}`).toBeTruthy();
      const page = Number(m![1]);
      const actual = text.findIndex((t, i) => i > 1 && t.includes(h)) + 1;
      expect(page, `page of ${h}`).toBe(actual);
    }
    expect(text[2]).toMatch(/Page 3 of \d+/);
    expect(text[0]).toContain('Internal delivery use only');
  });
});

describe('markdown export', () => {
  it('has a linked contents list whose anchors match the headings', async () => {
    const r = await exportDoc(sampleModel(), 'md', opts);
    const md = r.buffer.toString('utf8');
    expect(md).toContain('## Contents');
    const links = [...md.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
    const headings = [...md.matchAll(/^#{2,4} (.+)$/gm)].map((m) => slugAnchor(m[1]));
    expect(links.length).toBe(sampleModel().blocks.filter((b) => b.t === 'h').length);
    for (const l of links) expect(headings).toContain(l);
    expect(md).toContain('> **Assumption:** The employer group sends one full file each week.');
    expect(md).toContain('> **Question:** Q-01');
    expect(md).toContain('```mermaid');
    expect(md).toContain('Type \\| Length');
    expect(md).toContain('DE-006 (assumption)');
    expect(md).toContain('_[REQ-001, REQ-002]_');
  });
});

describe('xlsx export', () => {
  it('writes an About sheet with an index and one filtered, frozen sheet per table', async () => {
    const r = await exportDoc(sampleModel(), 'xlsx', opts);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buffer as unknown as ArrayBuffer);
    const about = wb.getWorksheet('About')!;
    expect(about).toBeTruthy();
    const aboutText: string[] = [];
    about.eachRow((row) => row.eachCell((c) => aboutText.push(String((c.value as { text?: string })?.text ?? c.value))));
    expect(aboutText).toContain('Data Elements');
    expect(aboutText).toContain(INTERNAL_LINE);
    const ws = wb.getWorksheet('Data Elements')!;
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.getRow(1).getCell(4).value).toBeNull();          // the only refs repeat each row's own id: no Sources column
    const fill = ws.getRow(3).getCell(1).fill as { fgColor?: { argb?: string } };
    expect(fill.fgColor?.argb).toBe('FFFDDCA5');
    expect(ws.rowCount).toBe(43);
  });
});

describe('xlsx numbers and sheet names', () => {
  it('keeps numbers numeric with the unit as a number format, and leaves ids and codes as text', async () => {
    const model = {
      ...sampleModel(),
      blocks: [
        { id: 't1', t: 'table' as const, columns: ['Story', 'Points', 'Duration', 'WBS', 'Group'], units: [null, null, 'days', null, null],
          rows: [{ cells: ['STO-001', '5', '3', '1.10', '0000041872'] }, { cells: ['STO-002', '8', '2', '1.2', '0000041873'] }] },
        { id: 't2', t: 'table' as const, columns: ['Item', 'Effort'], rows: [{ cells: ['A', '5 days'] }, { cells: ['B', '1 day'] }] },
      ],
    };
    const r = await exportDoc(model, 'xlsx', opts);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buffer as unknown as ArrayBuffer);
    const [ws, ws2] = [wb.worksheets[1], wb.worksheets[2]];
    expect(ws.getRow(2).getCell(2).value).toBe(5);
    expect(ws.getRow(2).getCell(3).value).toBe(3);
    expect(ws.getColumn(3).numFmt).toBe('#,##0 "days"');
    expect(ws.getRow(2).getCell(1).value).toBe('STO-001');
    expect(ws.getRow(2).getCell(4).value).toBe('1.10');
    expect(ws.getRow(2).getCell(5).value).toBe('0000041872');
    expect(ws2.getRow(2).getCell(2).value).toBe(5);
    expect(ws2.getColumn(2).numFmt).toBe('#,##0 "days"');
    expect(ws.getRow(1).font?.bold).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
  });

  it('shortens long sheet names meaningfully and keeps them unique', async () => {
    const { sheetName } = await import('./xlsx.ts');
    const used = new Set<string>();
    const a = sheetName('Legacy monthly roster to NVCA provider file layout', used);
    const b = sheetName('Legacy monthly roster to NVCA provider file quality rules', used);
    const c = sheetName('Legacy monthly roster to NVCA provider file layout', used);
    for (const n of [a, b, c]) expect(n.length).toBeLessThanOrEqual(31);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(a.endsWith('layout')).toBe(true);
    expect(b.endsWith('rules')).toBe(true);
  });
});

describe('csv export', () => {
  it('exports the first table', async () => {
    const r = await exportDoc(sampleModel(), 'csv', opts);
    expect(r.buffer.toString('utf8')).toContain('DE-002,Member ID,Text | 9');
  });
});

describe('drawio export', () => {
  it('writes every step and edge of the flow with swimlanes and change styling', async () => {
    const r = await exportDoc(sampleModel(), 'drawio', opts);
    const xml = r.buffer.toString('utf8');
    const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(xml);
    const diagrams = [parsed.mxfile.diagram].flat();
    expect(diagrams).toHaveLength(1);
    const cells: Record<string, string>[] = [diagrams[0].mxGraphModel.root.mxCell].flat();
    const ids = cells.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const steps = flow.data.steps;
    for (const s of steps) expect(ids).toContain(`FLW-01-${s.id}`);
    const edges = cells.filter((c) => c.edge === '1');
    for (const s of steps) for (const n of s.next) {
      expect(edges.some((e) => e.source === `FLW-01-${s.id}` && e.target === `FLW-01-${n.to}`), `${s.id}->${n.to}`).toBe(true);
    }
    expect(edges).toHaveLength(steps.reduce((a, s) => a + s.next.length, 0));
    const lanes = new Set(steps.map((s) => s.lane));
    expect(cells.filter((c) => c.style?.startsWith('swimlane'))).toHaveLength(lanes.size);
    const s3 = cells.find((c) => c.id === 'FLW-01-s3')!;
    expect(s3.style).toContain('rhombus');
    expect(s3.style).toContain('#dcfce7');
    expect(s3.value).toContain('[NEW]');
    expect(cells.find((c) => c.id === 'FLW-01-s2')!.value).toContain('[CHANGED]');
    for (const c of cells.filter((x) => x.vertex === '1')) expect(c.parent).toBeTruthy();
    expect(xml).toContain('as="geometry"');
  });

  it('refuses to export draw.io without flows', async () => {
    await expect(exportDoc(sampleModel(), 'drawio', { ...opts, flows: [] })).rejects.toThrow(/no process flows/);
    expect(() => flowsToDrawio([])).toThrow();
  });
});
