// Share packs in the Word export: the letter-style opening page, reply tables and the running header and footer.
// Called from docx.ts only for a model with `.pack` and for tables with `.reply`.
//
// A reply importer reads filled files back, so a reply table stays a plain Word table: one header row (repeated on
// every page), then one row per item, with one cell per model column in the model's order (no merged, nested or
// extra cells). The ref cell holds exactly the ref, in one paragraph. An answer cell holds only empty paragraphs
// for the recipient to type in. A choice cell holds one paragraph per choice: a tick-box content control
// (w:sdt with w14:checkbox, its w:alias the choice) followed by the choice as text.
import {
  Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ShadingType, BorderStyle, Header, Footer, PageNumber,
  TableLayoutType, VerticalAlign, TabStopType, Tab, CheckBox, PageBreak,
  type FileChild, type IBorderOptions,
} from 'docx';
import type { PackHeader } from '../../../shared/share.ts';
import { helveticaMeasure, wrap } from './layout.ts';
import {
  PACK, replyRoles, tagColumn, rowTag, flagText, replyWidths, answerMinHeight, longDate, plainDate, preparedFor, quoteLine, runningTitle,
  runningReplyBy, type ReplyTable,
} from './pack.ts';

const measure = helveticaMeasure(1);
const PAD_PT = 5.4;
const NONE: IBorderOptions = { style: BorderStyle.NONE, size: 0, color: 'auto' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const line = (color: string, size = 4): IBorderOptions => ({ style: BorderStyle.SINGLE, size, color });
const tw = (pt: number) => Math.round(pt * 20);

/** A small upper-case label ("REPLY BY"). */
function label(text: string, color: string = PACK.soft, after = 40): Paragraph {
  return new Paragraph({ spacing: { after }, keepNext: true, children: [new TextRun({ text: text.toUpperCase(), bold: true, size: 15, color, characterSpacing: 22 })] });
}

// ---- opening page ------------------------------------------------------------------------------------------------

/** The first page of a pack, ending with a page break. `width` is the content width in points. */
export function packOpening(h: PackHeader, width: number): FileChild[] {
  const W = tw(width);
  const out: FileChild[] = [
    label(h.projectName, PACK.soft, 160),
    new Paragraph({ spacing: { after: 120, line: 300, lineRule: 'auto' }, children: [new TextRun({ text: h.title, bold: true, size: 50, color: PACK.navy })] }),
    new Paragraph({
      spacing: { after: 360 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: PACK.hair, space: 14 } },
      children: [new TextRun({ text: preparedFor(h), size: 27, color: PACK.text })],
    }),
  ];

  // who and when on the left, the reply-by date in a shaded panel on the right
  const panelW = Math.round(Math.min(tw(212), W * 0.42));
  const gap = tw(28);
  const metaW = W - panelW - gap;
  const meta = [['From', h.from], ['Date', plainDate(h.date)], ['Reference', h.ref]].filter((m): m is [string, string] => !!m[1]);
  const metaCell = new TableCell({
    width: { size: metaW, type: WidthType.DXA }, borders: NO_BORDERS,
    children: meta.flatMap(([l, v], n) => [label(l, PACK.soft, 30), new Paragraph({ spacing: { after: n < meta.length - 1 ? 200 : 0 }, children: [new TextRun({ text: v, size: 22, color: PACK.text })] })]),
  });
  const day = h.replyBy ? longDate(h.replyBy) : '';
  const comma = day.indexOf(', ');
  const panel = new TableCell({
    width: { size: panelW, type: WidthType.DXA },
    shading: { type: ShadingType.CLEAR, fill: PACK.panel, color: 'auto' },
    borders: { top: NONE, bottom: NONE, right: NONE, left: line(PACK.navy, 36) },
    margins: { top: tw(15), bottom: tw(15), left: tw(18), right: tw(12) },
    verticalAlign: VerticalAlign.CENTER,
    children: h.replyBy
      ? [
        label('Reply by', PACK.navy, 100),
        ...(comma > 0 ? [new Paragraph({ spacing: { after: 20 }, children: [new TextRun({ text: day.slice(0, comma), size: 22, color: PACK.muted })] })] : []),
        new Paragraph({ children: [new TextRun({ text: comma > 0 ? day.slice(comma + 2) : day, bold: true, size: 38, color: PACK.navy })] }),
      ]
      : [label('Reference', PACK.navy, 100), new Paragraph({ children: [new TextRun({ text: h.ref, bold: true, size: 38, color: PACK.navy })] })],
  });
  out.push(new Table({
    width: { size: W, type: WidthType.DXA }, columnWidths: [metaW, gap, panelW], layout: TableLayoutType.FIXED, borders: NO_BORDERS,
    rows: [new TableRow({ children: [metaCell, new TableCell({ width: { size: gap, type: WidthType.DXA }, borders: NO_BORDERS, children: [new Paragraph({})] }), panel] })],
  }));

  // what we need
  out.push(
    new Paragraph({ spacing: { before: 480 }, keepNext: true, children: [new TextRun({ text: 'WHAT WE NEED FROM YOU', bold: true, size: 15, color: PACK.soft, characterSpacing: 22 })] }),
    new Paragraph({ spacing: { before: 80, after: h.note ? 240 : 320, line: 320, lineRule: 'auto' }, indent: { right: Math.round(W * 0.08) }, children: [new TextRun({ text: h.ask, size: 26, color: PACK.ink })] }),
  );
  if (h.note) {
    out.push(new Paragraph({
      spacing: { after: 360, line: 276, lineRule: 'auto' },
      indent: { left: tw(12), right: Math.round(W * 0.12) },
      border: { left: { style: BorderStyle.SINGLE, size: 16, color: PACK.rule, space: 10 } },
      children: [new TextRun({ text: h.note, italics: true, size: 21, color: PACK.muted })],
    }));
  }

  // the figures as one row of small numbers between two rules
  const figures = (h.figures ?? []).slice(0, 5);
  if (figures.length) {
    const fw = Math.round(Math.min(W / figures.length, tw(150)));
    const rest = W - fw * figures.length;
    const cells = figures.map((f, n) => new TableCell({
      width: { size: fw, type: WidthType.DXA },
      borders: { top: line(PACK.rule, 6), bottom: line(PACK.rule, 6), left: n ? line(PACK.hair, 6) : NONE, right: NONE },
      margins: { top: tw(9), bottom: tw(9), left: n ? tw(14) : 0, right: tw(6) },
      children: [
        new Paragraph({ spacing: { after: 20 }, children: [new TextRun({ text: f.value, bold: true, size: 44, color: PACK.navy })] }),
        new Paragraph({ children: [new TextRun({ text: f.label.toUpperCase(), bold: true, size: 15, color: PACK.soft, characterSpacing: 22 })] }),
      ],
    }));
    if (rest > 20) cells.push(new TableCell({ width: { size: rest, type: WidthType.DXA }, borders: { top: line(PACK.rule, 6), bottom: line(PACK.rule, 6), left: NONE, right: NONE }, children: [new Paragraph({})] }));
    out.push(new Table({
      width: { size: W, type: WidthType.DXA }, columnWidths: cells.map((_, n) => (n < figures.length ? fw : rest)), layout: TableLayoutType.FIXED,
      borders: NO_BORDERS, rows: [new TableRow({ cantSplit: true, children: cells })],
    }));
  }

  // how to reply: numbered steps
  if (h.howToReply.length) {
    out.push(new Paragraph({ spacing: { before: 440, after: 120 }, keepNext: true, children: [new TextRun({ text: 'HOW TO REPLY', bold: true, size: 15, color: PACK.soft, characterSpacing: 22 })] }));
    const numW = tw(30);
    out.push(new Table({
      width: { size: W, type: WidthType.DXA }, columnWidths: [numW, W - numW], layout: TableLayoutType.FIXED, borders: NO_BORDERS,
      rows: h.howToReply.map((step, n) => new TableRow({
        cantSplit: true,
        children: [
          new TableCell({ width: { size: numW, type: WidthType.DXA }, borders: NO_BORDERS, margins: { left: 0, right: 0, top: tw(2), bottom: tw(8) }, children: [new Paragraph({ children: [new TextRun({ text: `${n + 1}`, bold: true, size: 22, color: PACK.navy })] })] }),
          new TableCell({ width: { size: W - numW, type: WidthType.DXA }, borders: NO_BORDERS, margins: { left: 0, right: 0, top: tw(2), bottom: tw(8) }, children: [new Paragraph({ spacing: { line: 276, lineRule: 'auto' }, children: [new TextRun({ text: step, size: 21, color: PACK.text })] })] }),
        ],
      })),
    }));
  }
  out.push(
    new Paragraph({ spacing: { before: 480 }, children: [new TextRun({ text: quoteLine(h), size: 17, color: PACK.soft })] }),
    new Paragraph({ children: [new PageBreak()] }),
  );
  return out;
}

/** A small navy tag with white capitals ("BLOCKING"), padded with no-break spaces. */
function chipRun(text: string): TextRun {
  return new TextRun({ text: `\u00A0${text}\u00A0`, bold: true, size: 13, color: 'FFFFFF', characterSpacing: 18, shading: { type: ShadingType.CLEAR, fill: PACK.navy, color: 'auto' } });
}

// ---- reply tables ------------------------------------------------------------------------------------------------

const TEXT_HALF = 19;   // 9.5 pt
const NOTE_HALF = 17;   // 8.5 pt
const LINE_TW = 340;    // the ruled lines of an answer box, 17 pt apart

/** A reply table: a header row repeated on every page, then one row per item that is not split across pages. */
export function replyTableDocx(b: ReplyTable, width: number, kind: PackHeader['kind'] | undefined): FileChild[] {
  const roles = replyRoles(b);
  const widths = replyWidths(b, width, measure, TEXT_HALF / 2, PAD_PT + 1).map((w) => Math.floor(w * 20));
  const tagCol = tagColumn(roles);
  const minH = answerMinHeight(b, kind);
  const boxLines = Math.max(2, Math.floor((minH - 8) / (LINE_TW / 20)));
  // the answer box is as tall as the item's text, so a long question gets a long box (Calibri is narrower than the
  // Helvetica measure, so the estimate is taken a little short)
  const linesFor = (r: ReplyTable['rows'][number]) => {
    let pt = 0;
    roles.forEach((role, i) => {
      if (role !== 'text') return;
      const size = i === tagCol ? TEXT_HALF / 2 : NOTE_HALF / 2;
      const lines = wrap(String(r.cells[i] ?? ''), widths[i] / 20 - PAD_PT * 2, (w) => measure(w, size, false) * 0.9, measure(' ', size, false) * 0.9).length;
      pt = Math.max(pt, lines * size * 1.32 + (i === tagCol && rowTag(r) ? 14 : 0));
    });
    return Math.min(36, Math.max(boxLines, Math.floor(pt / (LINE_TW / 20))));
  };
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: b.columns.map((col, i) => new TableCell({
      width: { size: widths[i], type: WidthType.DXA },
      borders: { top: NONE, left: NONE, right: NONE, bottom: line(PACK.navy, 12) },
      margins: { top: tw(2), bottom: tw(5), left: tw(PAD_PT), right: tw(PAD_PT) },
      verticalAlign: VerticalAlign.BOTTOM,
      children: [new Paragraph({ keepNext: true, children: [new TextRun({ text: col.toUpperCase(), bold: true, size: 14, characterSpacing: 12, color: roles[i] === 'answer' || roles[i] === 'choice' ? PACK.navy : PACK.soft })] })],
    })),
  });
  const rows = b.rows.map((r, n) => {
    const tag = rowTag(r);
    const sep = n === 0 ? NONE : line(PACK.rule, 4);
    return new TableRow({
      cantSplit: true,
      children: b.columns.map((_, i) => {
        const role = roles[i];
        const base = {
          width: { size: widths[i], type: WidthType.DXA },
          borders: { top: sep, bottom: NONE, left: NONE, right: NONE },
          verticalAlign: VerticalAlign.TOP,
        };
        // (the header row keeps with the first item; items are not chained, so a tall pair never pushes a whole page on)
        const keepNext = false;
        if (role === 'answer') {
          // empty paragraphs that share a border draw as one box with a light rule between them: lines to write on
          const box = { style: BorderStyle.SINGLE, size: 4, color: PACK.boxLine, space: 4 } as const;
          return new TableCell({
            ...base,
            margins: { top: tw(8), bottom: tw(8), left: tw(PAD_PT + 3), right: tw(PAD_PT + 3) },
            children: Array.from({ length: linesFor(r) }, () => new Paragraph({
              keepNext,
              spacing: { line: LINE_TW, lineRule: 'exact', before: 0, after: 0 },
              border: { top: box, bottom: box, left: box, right: box, between: { style: BorderStyle.SINGLE, size: 2, color: 'DCE2EA', space: 1 } },
              shading: { type: ShadingType.CLEAR, fill: PACK.boxFill, color: 'auto' },
              children: [],
            })),
          });
        }
        if (role === 'choice') {
          return new TableCell({
            ...base,
            margins: { top: tw(9), bottom: tw(9), left: tw(PAD_PT), right: tw(PAD_PT) },
            children: (b.reply.choices ?? []).map((choice) => new Paragraph({
              keepNext,
              spacing: { after: 70 },
              children: [new CheckBox({ alias: choice }), new TextRun({ text: `  ${choice}`, size: TEXT_HALF, color: PACK.ink })],
            })),
          });
        }
        const text = String(r.cells[i] ?? '');
        if (role === 'flag') {
          const flag = flagText(b.columns[i], r.cells[i]);
          return new TableCell({
            ...base,
            margins: { top: tw(9), bottom: tw(9), left: tw(PAD_PT), right: tw(PAD_PT) },
            children: [new Paragraph({ keepNext, children: flag ? [chipRun(flag)] : [] })],
          });
        }
        if (role === 'ref') {
          return new TableCell({
            ...base,
            margins: { top: tw(9), bottom: tw(9), left: tw(PAD_PT), right: tw(PAD_PT) },
            children: [new Paragraph({ keepNext, children: [new TextRun({ text, bold: true, size: 20, color: PACK.navy })] })],
          });
        }
        const main = i === tagCol;
        const paras = text.split(/\r?\n/).map((p, k) => {
          const opt = /^([A-H]|Neither|Other)([:.)])\s+(.*)$/.exec(p);
          const size = main ? TEXT_HALF : NOTE_HALF;
          const color = main ? PACK.ink : PACK.muted;
          return new Paragraph({
            keepNext,
            spacing: { before: opt && k > 0 && !/^([A-H]|Neither|Other)[:.)]\s/.test(text.split(/\r?\n/)[k - 1] ?? '') ? 80 : 0, after: 30, line: 264, lineRule: 'auto' },
            ...(opt ? { indent: { left: 260, hanging: 260 } } : {}),
            children: opt
              ? [new TextRun({ text: `${opt[1]}${opt[2]}`, bold: true, size, color: PACK.navy }), new TextRun({ children: [new Tab(), opt[3]], size, color })]
              : [new TextRun({ text: p, size, color })],
          });
        });
        return new TableCell({
          ...base,
          margins: { top: tw(9), bottom: tw(9), left: tw(PAD_PT), right: tw(PAD_PT) },
          children: [
            ...(main && tag ? [new Paragraph({
              keepNext: true, spacing: { after: 80 },
              children: [chipRun(tag)],
            })] : []),
            ...paras,
          ],
        });
      }),
    });
  });
  return [
    new Table({
      width: { size: widths.reduce((a, x) => a + x, 0), type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      borders: NO_BORDERS,
      rows: [header, ...rows],
    }),
    new Paragraph({ spacing: { after: 200 }, children: [] }),
  ];
}

// ---- running header and footer ------------------------------------------------------------------------------------

/** Header (reference and title, reply-by date at the right) and footer (prepared for, page n of m). `width` in points. */
export function packRunning(h: PackHeader, width: number): { header: Header; first: Header; footer: Footer } {
  const right = [{ type: TabStopType.RIGHT, position: tw(width) }];
  const reply = runningReplyBy(h);
  const header = new Header({
    children: [new Paragraph({
      tabStops: right,
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: PACK.hair, space: 6 } },
      children: [
        new TextRun({ text: runningTitle(h), size: 15, color: PACK.soft }),
        ...(reply ? [new TextRun({ children: [new Tab(), reply], size: 15, bold: true, color: PACK.navy })] : []),
      ],
    })],
  });
  const footer = new Footer({
    children: [new Paragraph({
      tabStops: right,
      children: [
        new TextRun({ text: preparedFor(h), size: 15, color: PACK.soft }),
        new TextRun({ children: [new Tab(), 'Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 15, color: PACK.soft }),
      ],
    })],
  });
  return { header, first: new Header({ children: [new Paragraph({ children: [] })] }), footer };
}
