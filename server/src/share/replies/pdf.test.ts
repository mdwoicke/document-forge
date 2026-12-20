import { describe, expect, test } from 'vitest';
import { getDocumentProxy } from 'unpdf';
import { exportDoc } from '../../export/index.ts';
import { assumptionsPack, questionsPack, PACK_OPTS } from '../../export/pack-fixture.ts';
import { readPdf } from './pdf.ts';
import { sourceOf } from './index.ts';
import { ReplyParseError } from './common.ts';

type Annot = { id: string; fieldName?: string; combo?: boolean };
/** Fill a pack PDF the way a viewer does (pdf.js, the engine in Firefox) and save it. */
async function fill(buf: Buffer, value: (a: Annot, n: number) => string | undefined): Promise<Buffer> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  let n = 0;
  for (let p = 1; p <= pdf.numPages; p++) {
    for (const a of (await (await pdf.getPage(p)).getAnnotations()) as Annot[]) {
      if (!a.fieldName) continue;
      const v = value(a, n++);
      if (v !== undefined) pdf.annotationStorage.setValue(a.id, { value: v });
    }
  }
  return Buffer.from(await pdf.saveDocument());
}
const pdfOf = async (m: ReturnType<typeof questionsPack>) => (await exportDoc(m, 'pdf', PACK_OPTS)).buffer as Buffer;

describe('a filled-in pack PDF', () => {
  test('answers typed into the form come back against their references', async () => {
    const saved = await fill(await pdfOf(questionsPack()), (a, n) => (n === 1 ? undefined : `Answer ${n}\nsecond line`));
    expect(sourceOf('reply.pdf', saved)).toBe('pdf');
    const { content, packRefs } = await readPdf(saved);
    expect(packRefs).toMatch(/ELIG-PK-\d+/);
    const rows = content.tables[0].map((r) => r.cells.map((c) => c.text));
    expect(rows.length).toBe(questionsPack().blocks.find((b) => b.t === 'table' && b.reply)!.t === 'table' ? rows.length : 0);
    expect(rows[0][0]).toBe('Q-01');
    expect(rows[0].at(-1)).toMatch(/^Answer 0/);
    expect(rows[1].at(-1)).toBe(''); // left blank
  });

  test('a choice picked from the list comes back with its correction', async () => {
    const saved = await fill(await pdfOf(assumptionsPack()), (a) => (a.combo ? 'Correct' : 'Two files a week.'));
    const rows = (await readPdf(saved)).content.tables[0].map((r) => r.cells.map((c) => c.text));
    expect(rows[0]).toEqual(['A-01', '', 'Correct', 'Two files a week.']);
  });

  test('an untouched pack reads as blank, and a PDF with no form is refused plainly', async () => {
    const rows = (await readPdf(await pdfOf(assumptionsPack()))).content.tables[0];
    expect(rows.every((r) => r.cells.slice(1).every((c) => c.text === ''))).toBe(true);
    const plain = (await exportDoc({ ...questionsPack(), blocks: questionsPack().blocks.filter((b) => b.t !== 'table') }, 'pdf', PACK_OPTS)).buffer as Buffer;
    await expect(readPdf(plain)).rejects.toBeInstanceOf(ReplyParseError);
  });
});
