import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { extractText } from 'unpdf';
import type { DocType, FlowData, GraphNode } from '../../../shared/types.ts';
import { eligibilityFixture } from '../docs/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import { DOC_TYPES, TABULAR_DOCS } from '../docs/registry.ts';
import { getDoc } from '../docs/store.ts';
import { exportDoc } from './index.ts';
import { exportPackage } from './package.ts';
import { isCompact } from './common.ts';

const { ctx, project } = eligibilityFixture();
const g = loadGraph(ctx, project.id);
const flows = g.kind<FlowData>('flow') as GraphNode<FlowData>[];
const opts = { projectName: project.name, projectKey: project.key, flows, date: '2027-01-04T00:00:00Z' };

describe('exporting rendered documents', () => {
  it('writes the tech spec to Word with a filled, hyperlinked contents field and real headings', async () => {
    const model = getDoc(ctx, project.id, 'tech-spec');
    const r = await exportDoc(model, 'docx', opts);
    expect(r.fileName).toBe('ELIG-Technical-Specification-v1.docx');
    const zip = await JSZip.loadAsync(r.buffer);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toMatch(/TOC \\h \\o &quot;1-3&quot;/);
    expect(xml).toMatch(/PAGEREF _Toc\d+ \\h/); // entries carry page numbers and link to their headings
    expect(xml).toContain('Validation Rules [CHANGED]');
    expect(xml).toContain('Appendix E: Open Questions');
    expect(xml).toContain('Internal delivery use only. Generated with Document Forge; review before use.');
    expect(xml).toMatch(/w:pStyle w:val="Heading1"/);
    expect(xml).toMatch(/w:fill="FDDCA5"/); // assumptions are shaded amber
    expect(xml).toContain('Sources: [REQ-008');
    expect(await zip.file('word/settings.xml')!.async('string')).toContain('updateFields');
  });

  it('writes the tech spec to PDF with a contents page that gives each section its real page', async () => {
    const model = getDoc(ctx, project.id, 'tech-spec');
    const r = await exportDoc(model, 'pdf', opts);
    expect(r.buffer.subarray(0, 4).toString()).toBe('%PDF');
    const { text } = await extractText(new Uint8Array(r.buffer), { mergePages: false });
    expect(text[1]).toMatch(/Contents/);
    for (const h of ['Purpose and Scope', 'Appendix C: Validation Rules']) {
      const m = new RegExp(`${h.replace(/[[\]]/g, '\\$&')}[^\\n]*?(\\d+)\\s*(\\n|$)`).exec(text[1]);
      expect(m, h).toBeTruthy();
      const page = Number(m![1]);
      expect(text[page - 1]).toContain(h);
    }
  });

  it('writes the RTM to Excel with a sheet per table and an About index', async () => {
    const r = await exportDoc(getDoc(ctx, project.id, 'rtm'), 'xlsx', opts);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buffer as unknown as ArrayBuffer);
    expect(wb.worksheets[0].name).toBe('About');
    expect(wb.worksheets.length).toBeGreaterThan(1);
    for (const sheet of wb.worksheets.slice(1)) {
      expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect(sheet.autoFilter).toBeTruthy();
    }
    const ids = new Set<string>();
    for (const sheet of wb.worksheets.slice(1)) sheet.eachRow((row) => ids.add(String(row.getCell(1).value)));
    expect(ids.has('REQ-001')).toBe(true);
  });

  it('writes process flows to draw.io and Markdown with the mermaid source', async () => {
    const model = getDoc(ctx, project.id, 'process-flows');
    const d = await exportDoc(model, 'drawio', opts);
    const xml = d.buffer.toString('utf8');
    expect(xml).toContain('<mxfile');
    expect(xml).toContain('FLW-01-s3');
    const md = (await exportDoc(model, 'md', opts)).buffer.toString('utf8');
    expect(md).toContain('## Contents');
    expect(md).toContain('```mermaid');
    expect(md).toContain('Validate each record');
  });

  it.each(DOC_TYPES.map((m) => m.type))('exports %s to every format it lists', async (type: DocType) => {
    const model = getDoc(ctx, project.id, type);
    for (const f of DOC_TYPES.find((m) => m.type === type)!.formats) {
      const r = await exportDoc(model, f, opts);
      expect(r.buffer.length, `${type} ${f}`).toBeGreaterThan(f === 'md' || f === 'drawio' ? 200 : 2000);
      expect(r.fileName).toMatch(new RegExp(`^ELIG-[A-Za-z0-9-]+-v1\\.${f}$`));
      if (f === 'docx') {
        const xml = await (await JSZip.loadAsync(r.buffer)).file('word/document.xml')!.async('string');
        // one-page documents (status report, stakeholder update) have a title block and no contents page
        if (isCompact(model)) expect(xml, `${type} has no contents page`).not.toMatch(/TOC \\h/);
        else expect(xml, `${type} contents page entries`).toMatch(/PAGEREF _Toc\d+ \\h<\/w:instrText><w:fldChar w:fldCharType="separate"\/><w:t[^>]*>\d+</);
      }
    }
  }, 30000);
});

describe('the delivery package', () => {
  it('zips every document with an index that lists every file', async () => {
    const out = await exportPackage(ctx, project.id);
    expect(out.mime).toBe('application/zip');
    expect(out.fileName).toMatch(/^ELIG-delivery-package-\d{4}-\d{2}-\d{2}\.zip$/);
    const zip = await JSZip.loadAsync(out.buffer);
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    const root = 'ELIG-delivery-package/';
    expect(names).toContain(`${root}INDEX.md`);
    expect(names.filter((n) => n.endsWith('.docx'))).toHaveLength(31);
    expect(names.filter((n) => n.endsWith('.md') && !n.endsWith('INDEX.md'))).toHaveLength(31);
    expect(names.filter((n) => n.endsWith('.pdf'))).toHaveLength(0); // PDF is offered per document in the app
    expect(names.filter((n) => n.endsWith('.xlsx'))).toHaveLength(TABULAR_DOCS.size);
    expect(names.filter((n) => n.endsWith('.drawio')).length).toBe(2); // all flows, plus one file per flow
    const index = await zip.file(`${root}INDEX.md`)!.async('string');
    expect(index).toContain('## Contents');
    expect(index).toContain('Internal delivery use only');
    expect(index).not.toMatch(/\bgraph\b|\bstale\b|upstream|human-edited/i);
    expect(index).toMatch(/PDF of any document can be downloaded/);
    // section counts include sub-sections, matching what the Word contents page shows
    const tech = getDoc(ctx, project.id, 'tech-spec');
    const subs = tech.blocks.filter((b) => b.t === 'h' && b.level > 1).length;
    if (subs) expect(index).toMatch(new RegExp(`and ${subs} sub-sections?\\)`));
    for (const n of names) {
      if (n.endsWith('INDEX.md')) continue;
      const rel = n.slice(root.length);
      expect(index, rel).toContain(`(${encodeURI(rel)})`);
    }
    for (const m of DOC_TYPES) expect(index).toContain(`### ${m.type === 'raid' ? 'RAID Log' : m.title}`);
    expect(out.files).toHaveLength(names.length);
  }, 60000);

  it('packages an empty project without failing', async () => {
    const { ctx: c2, empty } = eligibilityFixture();
    const out = await exportPackage(c2, empty.id);
    const zip = await JSZip.loadAsync(out.buffer);
    expect(Object.keys(zip.files).some((n) => n.endsWith('INDEX.md'))).toBe(true);
    expect(Object.keys(zip.files).filter((n) => n.endsWith('.drawio'))).toHaveLength(0);
  }, 60000);
});
