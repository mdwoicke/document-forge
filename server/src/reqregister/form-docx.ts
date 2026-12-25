// The feature form as a Word file (design 8). It renders a FeatureForm (form-model.ts) and decides nothing about the
// words: the preview on screen renders the same model.
//
// Cell text is untrusted. It is written as text runs only, through the docx library, which escapes XML: no field codes,
// no hyperlinks (a flow link is written as plain text), no raw XML, no HTML. The file has no contents page and no page
// number fields, so document.xml holds no field at all.
//
// The requirement is verbatim: one paragraph per line of the stored text (formParagraphs). Every text element carries
// xml:space="preserve" (the docx library always writes it), so leading, trailing and repeated spaces survive. A tab is
// written as Word's tab element (<w:tab/>) between text pieces, which Word shows as a tab and which reads back as "\t".
// An empty line is an empty paragraph. Reading the cell back (unzip, take the text runs of each paragraph, a tab
// element as "\t", join the paragraphs with "\n") gives the stored requirement exactly.
import {
  AlignmentType, BorderStyle, Document, HeadingLevel, HeightRule, Packer, Paragraph, ShadingType, Tab, Table, TableCell,
  TableLayoutType, TableRow, TextRun, WidthType,
} from 'docx';
import type { FeatureForm, FormBlock, FormSection } from './form-types.ts';

const FONT = 'Calibri';
const GREY = '6B7280';
const HEADER_FILL = 'E5E7EB';
/** Light amber, as the app's other Word exports use for assumptions (Word's highlight colours have no amber). */
export const AMBER_FILL = 'FDDCA5';
const CONTENT_TW = 12240 - 2 * 1440; // Letter width less one inch margins, in twips
const TABLE_SIZE = 18;               // half points: 9 pt
const thin = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
const amber = { type: ShadingType.CLEAR, fill: AMBER_FILL, color: 'auto' } as const;

interface RunStyle { bold?: boolean; italics?: boolean; size?: number; color?: string }

/** One line as runs: the text pieces with a tab element between them. */
function lineRun(line: string, style: RunStyle = {}): TextRun {
  if (!line.includes('\t')) return new TextRun({ text: line, ...style });
  const parts = line.split('\t');
  const children: (string | Tab)[] = [];
  parts.forEach((p, i) => { if (i) children.push(new Tab()); children.push(p); });
  return new TextRun({ children, ...style });
}

/** One paragraph per line, each line exactly as given. */
function paragraphs(lines: string[], style: RunStyle = {}, extra: { shading?: typeof amber; indent?: boolean } = {}): Paragraph[] {
  return lines.map((l) => new Paragraph({
    children: [lineRun(l, style)],
    ...(extra.shading ? { shading: extra.shading } : {}),
    ...(extra.indent ? { indent: { left: 360 } } : {}),
  }));
}

const para = (text: string, style: RunStyle = {}) => paragraphs(text.split('\n'), style);

function cell(children: Paragraph[], width: number, opts: { header?: boolean; shade?: boolean } = {}): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    ...(opts.header ? { shading: { type: ShadingType.CLEAR, fill: HEADER_FILL, color: 'auto' } } : opts.shade ? { shading: amber } : {}),
    children: children.length ? children : [new Paragraph({ children: [new TextRun({ text: '' })] })],
  });
}

/** A table with a repeating header row and fixed column widths (twips, summing to the content width). */
function table(columns: string[], widths: number[], rows: { cells: Paragraph[][]; shade?: boolean; height?: number }[]): Table {
  const header = new TableRow({
    tableHeader: true, cantSplit: true,
    children: columns.map((c, i) => cell([new Paragraph({ keepNext: true, children: [new TextRun({ text: c, bold: true, size: TABLE_SIZE })] })], widths[i], { header: true })),
  });
  const body = rows.map((r) => new TableRow({
    ...(r.height ? { height: { value: r.height, rule: HeightRule.ATLEAST } } : {}),
    children: columns.map((_, i) => cell(r.cells[i] ?? [], widths[i], { shade: r.shade })),
  }));
  return new Table({
    width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: { top: thin, bottom: thin, left: thin, right: thin, insideHorizontal: thin, insideVertical: thin },
    rows: [header, ...body],
  });
}

const small = (s: string, style: RunStyle = {}) => para(s, { size: TABLE_SIZE, ...style });
const note = (s: string) => para(s, { italics: true, color: GREY });
const space = () => new Paragraph({ children: [] });

function blockContent(b: FormBlock): (Paragraph | Table)[] {
  switch (b.id) {
    case 'summary':
      return [table(['Item', 'Recorded'], [2600, CONTENT_TW - 2600], b.facts.map((f) => ({ cells: [small(f.label, { bold: true }), small(f.value)] })))];
    case 'requirements': {
      if (!b.rows.length) return note('No requirements are linked to this feature yet.');
      const widths = [1000, 1300, 1000, 1700, CONTENT_TW - 5000];
      return [table(b.columns, widths, b.rows.map((r) => ({
        cells: [
          [...small(r.id, { bold: true }), ...(r.excluded ? small('Left out of Jira by a decision on Rows.', { italics: true }) : []), ...(r.solutionNote ? small(r.solutionNote, { italics: true }) : [])],
          small(r.where), small(r.source || 'Not stated'), small(r.capability),
          paragraphs(r.paragraphs, { size: TABLE_SIZE }),
        ],
      })))];
    }
    case 'process': {
      const out: (Paragraph | Table)[] = note(b.note);
      if (b.flows.length) {
        out.push(table(['Cited in the register', 'Flow Inventory entry', 'Rows'], [2600, 4760, 2000], b.flows.map((f) => ({
          shade: !f.inInventory,
          cells: [
            small(f.cited),
            f.inInventory
              ? [...small([f.ref, f.name].filter(Boolean).join(' ')), ...(f.capability ? small(`Capability ${f.capability}`) : []), ...(f.link ? small(`File: ${f.link}`) : [])]
              : small('Not in the Flow Inventory: no entry has this name or reference.', { bold: true }),
            small(f.rowIds.join(', ')),
          ],
        }))));
      } else out.push(...para('No row of this feature cites a flow.'));
      if (b.noFlow.length && b.flows.length) out.push(...para(`No flow cited: ${b.noFlow.join(', ')}.`));
      // wave 2 (form-extras.ts): the flow files are named, not drawn; the linked callouts as typed in the flow file
      for (const f of b.flowFiles ?? []) out.push(...para(`Flow file for ${f.flowName}: ${f.fileName}`));
      out.push(...para('Tech-dev callouts this feature covers', { bold: true }));
      if (b.callouts?.length) {
        out.push(table(['Flow', 'Reference', 'Callout text'], [2600, 1400, CONTENT_TW - 4000], b.callouts.map((c) => ({
          cells: [small(c.flowName), c.ref ? small(c.ref) : small('No reference', { italics: true }), small(c.text)],
        }))));
      } else out.push(...para(b.calloutsNote ?? 'No tech-dev callout is linked to this feature yet.', { italics: true }));
      return out;
    }
    case 'new':
      if (!b.items.length) return [...(b.existedBefore ? para(b.existedBefore, { bold: true }) : []), ...note('No requirements are linked to this feature yet.')];
      return [...(b.existedBefore ? para(b.existedBefore, { bold: true }) : []), table(['Register ID', 'New for new system, as typed in the register'], [1400, CONTENT_TW - 1400], b.items.map((x) => ({
        cells: [small(x.id, { bold: true }), x.stated ? paragraphs(x.text.split('\n'), { size: TABLE_SIZE }) : small(x.text, { italics: true })],
      })))];
    case 'assumptions': {
      const out: (Paragraph | Table)[] = note(b.note);
      for (const x of b.items) {
        out.push(new Paragraph({ shading: amber, spacing: { before: 120 }, children: [new TextRun({ text: 'Open', bold: true }), new TextRun({ text: `  ${x.why}. ${x.rowIds.length === 1 ? 'Row' : 'Rows'} ${x.rowIds.join(', ')}.` })] }));
        out.push(...paragraphs(x.paragraphs, {}, { shading: amber, indent: true }));
      }
      return out;
    }
    case 'size':
      return para(b.text, b.sized ? { bold: true } : { italics: true });
    case 'jira':
      return [
        ...para(`Feature label: ${b.label}`),
        ...para(`Feature anchor issue: ${b.featureKey || 'Not imported yet'}`),
        ...(b.rows.length ? [table(['Register ID', 'Jira key'], [2000, CONTENT_TW - 2000], b.rows.map((r) => ({
          cells: [small(r.id, { bold: true }), r.state === 'imported' ? small(r.key) : small(r.state === 'excluded' ? 'Left out of Jira' : 'Not imported yet', { italics: true })],
        })))] : []),
        ...note(b.note),
      ];
    case 'signoff':
      return [
        ...para(b.sentence, { bold: true }),
        ...para(b.recorded),
        table(b.columns, [2200, 1800, 1700, 1400, CONTENT_TW - 7100], Array.from({ length: b.emptyRows }, () => ({ cells: [], height: 640 }))),
      ];
  }
}

const HEADING = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

function sectionContent(s: FormSection): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [new Paragraph({ heading: HEADING[s.level], children: [new TextRun({ text: s.heading })] })];
  if (s.note) out.push(...note(s.note));
  if (s.block) out.push(...blockContent(s.block));
  return out;
}

/** The Document object (exported for tests that look at the structure). */
export function formDocument(form: FeatureForm): Document {
  const children: (Paragraph | Table)[] = [
    new Paragraph({ alignment: AlignmentType.LEFT, spacing: { after: 120 }, children: [new TextRun({ text: form.title, bold: true, size: 36, color: '1F3A5F' })] }),
    ...para(`${form.projectName} (${form.projectKey})`, { color: GREY }),
  ];
  if (form.anchorNote) children.push(new Paragraph({ shading: amber, spacing: { before: 120 }, children: [new TextRun({ text: 'Anchor: ', bold: true }), new TextRun({ text: form.anchorNote })] }));
  if (form.assumedNote) children.push(new Paragraph({ shading: amber, spacing: { before: 120 }, children: [new TextRun({ text: 'Note: ', bold: true }), new TextRun({ text: form.assumedNote })] }));
  else if (form.templateName) children.push(...para(`Outline from the team's template ${form.templateName}.`, { color: GREY }));
  for (const s of form.sections) children.push(...sectionContent(s), space());
  children.push(...para(form.footer, { size: 16, color: GREY }));
  return new Document({
    creator: 'Document Forge',
    title: form.title,
    description: form.footer,
    styles: {
      default: {
        document: { run: { font: FONT, size: 21 } },
        heading1: { run: { font: FONT, size: 30, bold: true, color: '1F3A5F' }, paragraph: { spacing: { before: 320, after: 140 }, keepNext: true } },
        heading2: { run: { font: FONT, size: 25, bold: true, color: '1F3A5F' }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
        heading3: { run: { font: FONT, size: 22, bold: true, color: '334155' }, paragraph: { spacing: { before: 200, after: 100 }, keepNext: true } },
      },
    },
    sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } }, children }],
  });
}

/** The .docx bytes of a form. */
export async function formDocx(form: FeatureForm): Promise<Buffer> {
  return await Packer.toBuffer(formDocument(form));
}
