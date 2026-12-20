// A returned PDF: the pack's PDF is a fillable form (server/src/export/pack-pdf.ts). Each answer box is a text field and
// each choice a drop-down, and the field name says which item and column it belongs to, so a filled PDF is read by its
// fields, not by its page text. A printed, scanned or flattened PDF has no fields and cannot be read here.
import { getDocumentProxy } from 'unpdf';
import { MAX_FILE_BYTES, ReplyParseError, tidy, type PackLayout, type ParseResult } from './common.ts';
import { matchDocx, type DocxContent, type DocxRow } from './docx.ts';

const FIELD = /^forge\.(a|c)\.(\d+)\.(\d+)\.(\d+)\.(.+)$/;
const NO_FORM = 'No filled-in answer boxes were found in this PDF. It may have been printed, scanned or flattened. Paste the answers as text with their reference numbers instead.';

export async function readPdf(buf: Buffer): Promise<{ content: DocxContent; packRefs: string }> {
  if (buf.length > MAX_FILE_BYTES) throw new ReplyParseError('The file is larger than 10 MB. Send back only the filled-in pack.');
  const fields: Record<string, { value?: unknown }[]> = {};
  let packRefs = '';
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    if (pdf.numPages > 400) throw new ReplyParseError('The PDF has too many pages to read.');
    for (let p = 1; p <= pdf.numPages; p++) {
      for (const a of (await (await pdf.getPage(p)).getAnnotations()) as { fieldName?: string; fieldValue?: unknown }[]) {
        if (typeof a.fieldName !== 'string') continue;
        const v = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
        (fields[a.fieldName] ??= []).push({ value: v });
      }
    }
    try { const meta = await pdf.getMetadata(); const info = (meta?.info ?? {}) as Record<string, unknown>; packRefs = `${String(info.Subject ?? '')} ${String(info.Keywords ?? '')}`.slice(0, 2000); } catch { /* no document properties */ }
  } catch (e) { if (e instanceof ReplyParseError) throw e; throw new ReplyParseError('This file could not be opened as a PDF. Send the filled-in pack as it was saved, or paste the reply text instead.'); }
  // one row per item: cells placed at the columns the field names give
  const rows = new Map<string, { refCol: number; cells: Map<number, string[]> }>();
  let n = 0;
  for (const [name, list] of Object.entries(fields)) {
    const m = FIELD.exec(name);
    if (!m) continue;
    if (++n > 5000) throw new ReplyParseError('The PDF has too many form fields to read.');
    const [, , refCol, col, , ref] = m;
    const v = list.map((f) => f?.value).find((x) => typeof x === 'string' && x.trim()) as string | undefined;
    const row = rows.get(ref) ?? { refCol: Number(refCol), cells: new Map<number, string[]>() };
    rows.set(ref, row);
    const at = row.cells.get(Number(col)) ?? [];
    if (v) at.push(v.replace(/\r\n?/g, '\n'));
    row.cells.set(Number(col), at);
  }
  if (!rows.size) throw new ReplyParseError(NO_FORM);
  const table: DocxRow[] = [...rows.entries()].map(([ref, r]) => {
    const width = Math.min(60, Math.max(r.refCol, ...r.cells.keys()) + 1);
    const cells = Array.from({ length: width }, (_, i) => {
      const text = i === r.refCol ? ref : (r.cells.get(i) ?? []).join('\n');
      return { segs: [{ text, struck: false }], text: tidy(text) };
    });
    return { cells } as DocxRow;
  });
  return { content: { tables: [table], paragraphs: [] }, packRefs };
}

export async function parsePdf(buf: Buffer, lay: PackLayout): Promise<ParseResult> {
  return matchDocx((await readPdf(buf)).content, lay, { sheets: true });
}
