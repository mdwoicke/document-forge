import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { getDocumentProxy, getResolvedPDFJS, extractText } from 'unpdf';
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import { PAGE_POINTS } from './common.ts';
import {
  diagramArea, placeDiagram, diagramTitle, diagramPlacements, leadInStart, MIN_SCALE, MAX_SCALE, TOO_LARGE_NOTE, type Diagram,
} from './diagram.ts';
import { exportPdf } from './pdf.ts';
import { exportDocx } from './docx.ts';

// a 1 by 1 white PNG: the exporters size pictures from the diagram's CSS size, not from the image
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');

/** Diagram sizes (CSS pixels) seen in the sample projects, plus the edge cases: tiny, wide, tall and below the floor. */
const SIZES: [number, number][] = [
  [317, 360], [620, 411], [1029, 507], [1448, 720], [1594, 714], [1609, 424], [1644, 430], [1674, 408], [1520, 1285],
  [766, 1473], [806, 1560], [952, 1437], [874, 1402], [276, 1042], [520, 1700], [2600, 900], [3000, 2400],
];

function model(sizes: [number, number][]): { m: DocModel; drawn: Map<string, Diagram | null> } {
  const blocks: DocBlock[] = [];
  const drawn = new Map<string, Diagram | null>();
  sizes.forEach(([w, h], n) => {
    const code = `flowchart TB\n  a${n}["Box ${n} ${w}x${h}"] --> b${n}["Next"]`;
    drawn.set(code, { png: PNG, width: w, height: h });
    if (n % 3 === 0) blocks.push({ id: `p${n}`, t: 'p', text: `Body text before part ${n}. `.repeat(18) });
    blocks.push({ id: `h${n}`, t: 'h', level: 2, text: `Diagram part ${n}` });
    blocks.push({ id: `i${n}`, t: 'p', text: `How to read part ${n}: boxes are steps, arrows run from each step to the next.` });
    blocks.push({ id: `m${n}`, t: 'mermaid', code });
  });
  return {
    m: { type: 'process-flows', title: 'Diagram parity', projectId: 'p', version: 1, generatedAt: '2027-01-04T09:00:00.000Z', stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, blocks },
    drawn,
  };
}

/** Orientation of every picture in the PDF, in order. */
async function pdfPictures(buf: Buffer): Promise<boolean[]> {
  const pdfjs = await getResolvedPDFJS();
  const doc = await getDocumentProxy(new Uint8Array(buf));
  const out: boolean[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const [, , w, h] = page.view;
    const ops = await page.getOperatorList();
    for (const fn of ops.fnArray) if (fn === pdfjs.OPS.paintImageXObject) out.push(w > h);
  }
  return out;
}

/** Orientation of every picture in the Word document, in order (from the section each sits in). */
async function docxPictures(buf: Buffer): Promise<{ landscape: boolean[]; xml: string }> {
  const xml = await (await JSZip.loadAsync(buf)).file('word/document.xml')!.async('string');
  const out: boolean[] = [];
  let pending = 0;
  for (const m of xml.matchAll(/<pic:pic\b|<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)) {
    if (m[0].startsWith('<pic:pic')) { pending++; continue; }
    const land = /w:orient="landscape"/.test(m[0]);
    for (; pending > 0; pending--) out.push(land);
  }
  return { landscape: out, xml };
}

describe('one sizing rule for diagrams', () => {
  it('gives the same drawing area for every page size and orientation', () => {
    expect(diagramArea(PAGE_POINTS.Letter, false)).toEqual({ w: 468, h: 612 });
    expect(diagramArea(PAGE_POINTS.Letter, true)).toEqual({ w: 648, h: 432 });
    const a4 = diagramArea(PAGE_POINTS.A4, true);
    expect(a4.w).toBeCloseTo(697.89, 1);
    expect(a4.h).toBeCloseTo(415.28, 1);
  });

  it('caps the size of small diagrams so neighbours print at similar text sizes', () => {
    const p = placeDiagram({ width: 300, height: 200 }, PAGE_POINTS.Letter);
    expect(p).toEqual({ landscape: false, scale: MAX_SCALE, small: false });
  });

  it('puts a wide diagram on a landscape page and never drops one below the floor', () => {
    expect(placeDiagram({ width: 1448, height: 720 }, PAGE_POINTS.Letter).landscape).toBe(true);
    const tooWide = placeDiagram({ width: 3000, height: 900 }, PAGE_POINTS.Letter);
    expect(tooWide).toMatchObject({ landscape: true, small: true });
    expect(tooWide.scale).toBeGreaterThan(0);
    const tooTall = placeDiagram({ width: 520, height: 1700 }, PAGE_POINTS.Letter);
    expect(tooTall).toMatchObject({ landscape: false, small: true }); // a tall one is best on a portrait page
    expect(placeDiagram({ width: 766, height: 1296 }, PAGE_POINTS.Letter, 60).scale).toBeGreaterThanOrEqual(MIN_SCALE);
  });

  it('takes the title from Mermaid front matter, else the nearest heading', () => {
    expect(diagramTitle('---\ntitle: "FLW-01 stage 7 of 8"\n---\nflowchart TB\n a --> b', 'Heading')).toBe('FLW-01 stage 7 of 8');
    expect(diagramTitle('flowchart TB\n a --> b', 'Other systems (part 1 of 2)')).toBe('Other systems (part 1 of 2)');
  });

  it('finds the heading and lead-in that go with a diagram', () => {
    const { m } = model([[300, 200]]);
    expect(leadInStart(m.blocks, m.blocks.length - 1)).toBe(1);
  });

  for (const size of ['Letter', 'A4'] as const) {
    it(`PDF and Word print every diagram, in the same orientation (${size})`, { timeout: 60_000 }, async () => {
      const { m, drawn } = model(SIZES);
      const opts = { projectName: 'Parity', projectKey: 'PAR', pageSize: size };
      const [pdf, docx] = await Promise.all([exportPdf(m, opts, drawn), exportDocx(m, opts, drawn)]);
      const p = await pdfPictures(pdf);
      const w = await docxPictures(docx);
      const expected = [...diagramPlacements(m.blocks, drawn, PAGE_POINTS[size]).values()];
      expect(p).toHaveLength(SIZES.length);
      expect(w.landscape).toHaveLength(SIZES.length);
      expect(p).toEqual(w.landscape);
      expect(p).toEqual(expected.map((x) => x.landscape));
      // no picture is replaced by a note; a small one is named in a note under it, in both
      const { text } = await extractText(new Uint8Array(pdf), { mergePages: true });
      expect(text).not.toContain(TOO_LARGE_NOTE);
      expect(w.xml).not.toContain(TOO_LARGE_NOTE);
      const small = expected.filter((x) => x.small).length;
      expect(small).toBeGreaterThan(0);
      expect((text.match(/is small in print/g) ?? []).length).toBe(small);
      expect((w.xml.match(/is small in print/g) ?? []).length).toBe(small);
      expect(text).toContain(`Figure ${SIZES.length}: Diagram part ${SIZES.length - 1}`);
      expect(w.xml).toContain(`Figure ${SIZES.length}: Diagram part ${SIZES.length - 1}`);
    });
  }

  it('starts a new page rather than squeezing a diagram under text', { timeout: 60_000 }, async () => {
    // a long paragraph fills most of a page, then a tall diagram: it moves to the next page with its heading
    const blocks: DocBlock[] = [
      { id: 'p', t: 'p', text: 'Text that fills the page. '.repeat(120) },
      { id: 'h', t: 'h', level: 2, text: 'Tall diagram' },
      { id: 'o', t: 'p', text: 'What the flow does.' },
      { id: 'i', t: 'p', text: 'How to read it.' },
      { id: 'm', t: 'mermaid', code: 'flowchart TB\n a --> b' },
    ];
    const drawn = new Map<string, Diagram | null>([['flowchart TB\n a --> b', { png: PNG, width: 600, height: 1000 }]]);
    const m: DocModel = { type: 'process-flows', title: 'Squeeze', projectId: 'p', version: 1, generatedAt: '2027-01-04T09:00:00.000Z', stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, blocks, compact: true };
    const pdf = await exportPdf(m, { projectName: 'S', projectKey: 'S' }, drawn);
    const { text } = await extractText(new Uint8Array(pdf), { mergePages: false });
    expect(text).toHaveLength(2);
    expect(text[0]).not.toContain('Tall diagram');
    expect(text[1]).toContain('Tall diagram');
    expect(text[1]).toContain('What the flow does.');
    expect(text[1]).toContain('How to read it.');
    expect(text[1]).toContain('Figure 1: Tall diagram');
  });

  it('never shrinks a diagram below the legibility floor to keep it under text', { timeout: 60_000 }, async () => {
    const pdfjs = await getResolvedPDFJS();
    const code = 'flowchart TB\n a --> b';
    const drawn = new Map<string, Diagram | null>([[code, { png: PNG, width: 600, height: 1300 }]]);
    for (const n of [2, 6, 10, 14, 18, 24]) {
      const blocks: DocBlock[] = [
        { id: 'p', t: 'p', text: 'Text before the diagram. '.repeat(n * 5) },
        { id: 'h', t: 'h', level: 2, text: 'Diagram' },
        { id: 'i', t: 'p', text: 'How to read it.' },
        { id: 'm', t: 'mermaid', code },
      ];
      const m: DocModel = { type: 'process-flows', title: 'Floor', projectId: 'p', version: 1, generatedAt: '2027-01-04T09:00:00.000Z', stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, blocks, compact: true };
      const pdf = await getDocumentProxy(new Uint8Array(await exportPdf(m, { projectName: 'F', projectKey: 'F' }, drawn)));
      let height = 0;
      for (let p = 1; p <= pdf.numPages; p++) {
        const ops = await (await pdf.getPage(p)).getOperatorList();
        ops.fnArray.forEach((fn: number, k: number) => {
          if (fn !== pdfjs.OPS.paintImageXObject) return;
          for (let j = k - 1; j >= 0; j--) if (ops.fnArray[j] === pdfjs.OPS.transform) { height = Math.abs(ops.argsArray[j][3]); break; }
        });
      }
      expect(height / 1300).toBeGreaterThanOrEqual(MIN_SCALE - 1e-6);
    }
  });
});
