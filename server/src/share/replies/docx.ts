// A returned Word file. The document's tables are read (nested tables too); a row belongs to an item when one of its
// cells holds just that item's reference. The answer is the text of the row's other cells that were not printed by
// us, and the choice is the ticked box (a Word check box, ☒/☑, [x], "X"), the one alternative left when the others were
// struck through or deleted with track changes, or the choice word left alone. Rows can be in any order, missing or
// copied. Text outside the reply tables that is not the pack's own wording goes to `unmatched`, and a line there that
// starts with a reference fills that item when its row came back blank. Works on files saved by Word, Google Docs and
// LibreOffice: only document.xml is read, with entity declarations refused and its size capped.
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import {
  MAX_FILE_BYTES, ReplyParseError, addFound, isSent, leadingChoice, normRef, normText, pushUnmatched, readChoice, segsText, tidy,
  type Found, type PackLayout, type ParseResult, type Seg,
} from './common.ts';
import { parseText } from './text.ts';

const MAX_XML_BYTES = 60 * 1024 * 1024;

type XNode = Record<string, unknown>;
const tagOf = (n: XNode): string | undefined => Object.keys(n).find((k) => k !== ':@');
const kids = (n: XNode): XNode[] => { const t = tagOf(n); const v = t ? n[t] : undefined; return Array.isArray(v) ? (v as XNode[]) : []; };
const attr = (n: XNode, name: string): string | undefined => { const a = n[':@'] as Record<string, unknown> | undefined; const v = a?.[name]; return v === undefined ? undefined : String(v); };
const find = (n: XNode, tag: string): XNode | undefined => kids(n).find((k) => tagOf(k) === tag);
const textOf = (n: XNode): string => kids(n).map((k) => (typeof k['#text'] === 'string' || typeof k['#text'] === 'number' ? String(k['#text']) : '')).join('');
const isOn = (n: XNode | undefined) => !!n && !['0', 'false', 'off', 'none'].includes((attr(n, 'w:val') ?? '').toLowerCase());

// Wingdings / Wingdings 2 / Segoe UI Symbol code points Word and LibreOffice use for tick boxes
const SYM_TICKED = new Set(['F0FE', 'F0FD', 'F078', 'F053', 'F052', 'F0FC', 'F050', 'F0FB', '2612', '2611', '2713', '2714', '2717', '2718']);
const SYM_EMPTY = new Set(['F0A8', 'F06F', 'F0A3', 'F0A1', 'F0A0', '2610', '25A1']);

export interface DocxCell { segs: Seg[]; text: string }
export interface DocxRow { cells: DocxCell[] }
export interface DocxContent { tables: DocxRow[][]; paragraphs: string[] }

/** Read the tables and loose paragraphs of a .docx. */
export async function readDocx(buf: Buffer): Promise<DocxContent> {
  if (buf.length > MAX_FILE_BYTES) throw new ReplyParseError('The file is larger than 10 MB. Send back only the filled-in pack.');
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(buf); } catch { throw new ReplyParseError('This file could not be opened as a Word document (.docx). Save it as .docx and try again, or paste the reply text instead.'); }
  const entry = zip.file('word/document.xml');
  if (!entry) throw new ReplyParseError('This file has no Word document body. Save it as .docx (not .doc or .odt) and try again.');
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof size === 'number' && size > MAX_XML_BYTES) throw new ReplyParseError('The Word document is too large to read.');
  const xml = await entry.async('string');
  if (xml.length > MAX_XML_BYTES) throw new ReplyParseError('The Word document is too large to read.');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml.slice(0, 4096)) || /<!ENTITY/i.test(xml)) throw new ReplyParseError('This Word document declares its own entities, which is not something Word writes. It was not read.');
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', trimValues: false, parseTagValue: false, parseAttributeValue: false, processEntities: true, htmlEntities: false });
  let tree: XNode[];
  try { tree = parser.parse(xml) as XNode[]; } catch { throw new ReplyParseError('The Word document could not be read; it may be damaged. Open it in Word, save it again as .docx, and retry.'); }
  const doc = tree.find((n) => tagOf(n) === 'w:document');
  const body = doc ? find(doc, 'w:body') : undefined;
  const out: DocxContent = { tables: [], paragraphs: [] };
  if (body) walkBlocks(kids(body), out);
  return out;
}

/** Block-level content: paragraphs, tables, content controls and tracked insertions holding them. */
function walkBlocks(nodes: XNode[], out: DocxContent): void {
  for (const n of nodes) {
    const t = tagOf(n);
    if (t === 'w:p') { const s = segsText(paraSegs(n)).trim(); if (s) out.paragraphs.push(s); }
    else if (t === 'w:tbl') out.tables.push(readTable(n, out));
    else if (t === 'w:sdt') { const c = find(n, 'w:sdtContent'); if (c) walkBlocks(kids(c), out); }
    else if (t === 'w:customXml' || t === 'w:ins' || t === 'w:moveTo' || t === 'w:smartTag') walkBlocks(kids(n), out);
  }
}

function readTable(tbl: XNode, out: DocxContent): DocxRow[] {
  const rows: DocxRow[] = [];
  const collectRows = (nodes: XNode[]) => {
    for (const n of nodes) {
      const t = tagOf(n);
      if (t === 'w:tr') {
        // a row deleted with track changes is gone
        const trPr = find(n, 'w:trPr');
        if (trPr && find(trPr, 'w:del')) continue;
        const cells: DocxCell[] = [];
        const collectCells = (cs: XNode[]) => {
          for (const c of cs) {
            const ct = tagOf(c);
            if (ct === 'w:tc') {
              const segs: Seg[] = [];
              for (const b of kids(c)) {
                const bt = tagOf(b);
                if (bt === 'w:p') { if (segs.length) segs.push({ text: '\n' }); segs.push(...paraSegs(b)); }
                else if (bt === 'w:tbl') out.tables.push(readTable(b, out)); // nested: read as its own table
                else if (bt === 'w:sdt') { const sc = find(b, 'w:sdtContent'); for (const p of sc ? kids(sc) : []) if (tagOf(p) === 'w:p') { if (segs.length) segs.push({ text: '\n' }); segs.push(...paraSegs(p)); } }
              }
              cells.push({ segs, text: tidy(segsText(segs)) });
            } else if (ct === 'w:sdt') { const sc = find(c, 'w:sdtContent'); if (sc) collectCells(kids(sc)); }
            else if (ct === 'w:customXml') collectCells(kids(c));
          }
        };
        collectCells(kids(n));
        rows.push({ cells });
      } else if (t === 'w:sdt') { const sc = find(n, 'w:sdtContent'); if (sc) collectRows(kids(sc)); }
      else if (t === 'w:customXml') collectRows(kids(n));
    }
  };
  collectRows(kids(tbl));
  return rows;
}

/** The runs of one paragraph, with strike-through, tracked deletions and tick boxes kept. */
function paraSegs(p: XNode): Seg[] {
  const segs: Seg[] = [];
  let field: { box?: boolean } | undefined; // inside a legacy FORMCHECKBOX field
  const visit = (nodes: XNode[], deleted: boolean) => {
    for (const n of nodes) {
      const t = tagOf(n);
      if (t === 'w:r') run(n, deleted);
      else if (t === 'w:ins' || t === 'w:moveTo' || t === 'w:hyperlink' || t === 'w:smartTag' || t === 'w:customXml' || t === 'w:fldSimple' || t === 'w:dir' || t === 'w:bdo') visit(kids(n), deleted);
      else if (t === 'w:del' || t === 'w:moveFrom') visit(kids(n), true);
      else if (t === 'w:sdt') {
        const pr = find(n, 'w:sdtPr');
        const cb = pr ? (find(pr, 'w14:checkbox') ?? find(pr, 'w15:checkbox')) : undefined;
        const content = find(n, 'w:sdtContent');
        if (cb) { const ch = find(cb, 'w14:checked') ?? find(cb, 'w15:checked'); segs.push({ box: !!ch && isOn(ch) && attr(ch, 'w14:val') !== '0' }); }
        else if (content) visit(kids(content), deleted);
      }
    }
  };
  const run = (r: XNode, deleted: boolean) => {
    const rPr = find(r, 'w:rPr');
    const struck = !!rPr && (isOn(find(rPr, 'w:strike')) || isOn(find(rPr, 'w:dstrike')));
    const hidden = !!rPr && isOn(find(rPr, 'w:vanish'));
    for (const c of kids(r)) {
      const t = tagOf(c);
      if (t === 'w:fldChar') {
        const type = attr(c, 'w:fldCharType');
        if (type === 'begin') {
          const ff = find(c, 'w:ffData');
          const cb = ff ? find(ff, 'w:checkBox') : undefined;
          if (cb) { const chk = find(cb, 'w:checked'); const def = find(cb, 'w:default'); field = { box: chk ? isOn(chk) : def ? isOn(def) : false }; segs.push({ box: field.box! }); }
        } else if (type === 'end') field = undefined;
        continue;
      }
      if (field) continue; // the field's own display runs
      if (hidden) continue;
      if (t === 'w:t') segs.push({ text: textOf(c), struck, deleted });
      else if (t === 'w:delText') segs.push({ text: textOf(c), struck, deleted: true });
      else if (t === 'w:tab') segs.push({ text: '\t' });
      else if (t === 'w:br' || t === 'w:cr') segs.push({ text: '\n' });
      else if (t === 'w:noBreakHyphen') segs.push({ text: '-' });
      else if (t === 'w:sym') {
        const ch = (attr(c, 'w:char') ?? '').toUpperCase().replace(/^0+(?=.{4})/, '');
        if (SYM_TICKED.has(ch)) segs.push({ box: true });
        else if (SYM_EMPTY.has(ch)) segs.push({ box: false });
      }
    }
  };
  visit(kids(p), false);
  return segs;
}

// ---------------------------------------------------------------- matching rows to items

/** The cell holding just a ref, as "Q-02" or "Q-02 (blocking)" with a short printed tag after it. */
function refCell(cell: DocxCell, lay: PackLayout): string | undefined {
  const whole = lay.refs.get(normRef(cell.text));
  if (whole) return whole;
  const [first, ...rest] = cell.text.split(/\s+/);
  const ref = first ? lay.refs.get(normRef(first)) : undefined;
  const tail = rest.join(' ');
  return ref && tail.length <= 24 && rest.length <= 3 ? ref : undefined;
}

type Role = 'ref' | 'context' | 'answer' | 'choice';

/** Column roles read from a header row ("Ref", "Question", "Confirm or correct", "Your answer"), or undefined. */
export function headerRoles(row: DocxRow, lay: PackLayout): Role[] | undefined {
  if (row.cells.some((c) => refCell(c, lay))) return undefined;
  const roles = row.cells.map((c): Role | undefined => {
    const t = normText(c.text);
    if (!t) return undefined;
    if (/^(ref|reference|item|id|no\.?)$/.test(t)) return 'ref';
    if (/\b(your answer|answer|your reply|reply|correction|corrected|comments?|your wording|right wording|notes?|response)\b/.test(t)) return 'answer';
    if (/\b(confirm|correct|accept|choice|choose|tick|decision|your call)\b/.test(t)) return 'choice';
    return 'context';
  });
  if (!roles.includes('ref') || !roles.includes('answer') && !roles.includes('choice')) return undefined;
  return roles.map((r) => r ?? 'context');
}

/** Decide what each cell of an item's row is: from the preview's reply hint when the row lines up, else by content. */
function roles(row: DocxRow, refIdx: number, ref: string, lay: PackLayout, header?: Role[]): Role[] {
  const item = lay.items.get(ref)!;
  const tab = item.table;
  if (tab && row.cells.length === tab.columns.length) {
    const shift = refIdx - tab.hint.refColumn;
    if (shift === 0) {
      return row.cells.map((_, i) => (i === refIdx ? 'ref' : tab.hint.answerColumns.includes(i) ? 'answer' : i === tab.hint.choiceColumn ? 'choice' : 'context'));
    }
  }
  if (header && header.length === row.cells.length && header[refIdx] === 'ref') return header;
  return row.cells.map((c, i) => {
    if (i === refIdx) return 'ref';
    if (item.choices.length >= 2) {
      const n = normText(segsText(c.segs));
      const present = item.choices.filter((ch) => new RegExp(`(?<![\\p{L}\\p{N}])${ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(n)).length;
      const hasBox = c.segs.some((g) => 'box' in g) || /[☐☒☑□]|\[\s*[xX]?\s*\]/.test(segsText(c.segs));
      if (present >= 2 || (present >= 1 && hasBox)) return 'choice';
    }
    if (!c.text) return 'answer';
    return isSent(c.text, lay, item.sent) ? 'context' : 'answer';
  });
}

/**
 * Match rows to items. `sheets`: the content is a workbook, whose sheets with no item row at all (a cover or "About"
 * sheet the exporter writes) are left out of the unmatched text.
 */
export function matchDocx(content: DocxContent, lay: PackLayout, opts: { sheets?: boolean } = {}): ParseResult {
  const found = new Map<string, Found>();
  const unmatched: string[] = [];
  const blankRefs = new Set<string>();
  for (const table of content.tables) {
    if (opts.sheets && !table.some((r) => r.cells.some((c) => refCell(c, lay)))) continue;
    let header: Role[] | undefined;
    for (const row of table) {
      const h = headerRoles(row, lay);
      if (h) { header = h; continue; }
      let refIdx = -1, ref: string | undefined;
      for (let i = 0; i < row.cells.length && !ref; i++) { const r = refCell(row.cells[i], lay); if (r) { ref = r; refIdx = i; } }
      if (!ref) {
        // a header row, a row of ours, or a row the recipient added: keep only text that is not ours
        const typed = row.cells.map((c) => c.text).filter((t) => t && !isSent(t, lay));
        if (typed.length) pushUnmatched(unmatched, typed.join('\n'), lay);
        continue;
      }
      const item = lay.items.get(ref)!;
      const rs = roles(row, refIdx, ref, lay, header);
      const answers: string[] = [];
      const warnings: string[] = [];
      let choice: string | undefined;
      rs.forEach((role, i) => {
        const cell = row.cells[i];
        if (role === 'answer' && cell.text) answers.push(tidy(segsText(cell.segs.filter((g) => !('text' in g) || !g.deleted))));
        else if (role === 'choice') {
          const read = readChoice(cell.segs, item.choices);
          if (read.choice) choice = read.choice;
          if (read.warning) warnings.push(read.warning);
          const rest = tidy(read.rest);
          if (rest && !isSent(rest, lay, item.sent)) answers.push(rest);
        } else if (role === 'context' && item.table && cell.text) {
          // the recipient wrote into a printed cell: keep what they changed, so nothing is lost
          const printed = normText(item.table.cells[i] ?? '');
          if (printed && normText(cell.text) !== printed && !isSent(cell.text, lay, item.sent)) {
            warnings.push('The printed wording in this row was changed by the recipient. What they wrote there is in the unmatched text below.');
            pushUnmatched(unmatched, `${ref} (printed text changed): ${cell.text}`, lay);
          }
        }
      });
      let reply = tidy(answers.join('\n\n'));
      // "Confirm" or "Correct: 45 days" typed in the answer box instead of ticking
      if (!choice && item.choices.length && reply) {
        const lead = leadingChoice(reply, item.choices);
        if (lead.choice) { choice = lead.choice; reply = lead.rest; }
      }
      if (!reply && !choice) blankRefs.add(ref);
      addFound(found, { ref, reply, choice, warnings });
    }
  }
  // text typed outside the boxes: a line that starts with a ref fills an item that came back blank
  const loose = content.paragraphs.filter((p) => !isSent(p, lay));
  if (loose.length) {
    const fromText = parseText(loose.join('\n\n'), lay);
    for (const [ref, f] of fromText.found) {
      const cur = found.get(ref);
      if ((!cur || (!cur.reply && !cur.choice)) && (f.reply || f.choice)) {
        found.set(ref, { ...f, warnings: [...f.warnings, 'This answer was typed outside the reply table, on a line starting with the reference.'] });
        blankRefs.delete(ref);
      } else if (f.reply) pushUnmatched(unmatched, `${ref}: ${f.reply}`, lay);
    }
    for (const u of fromText.unmatched) pushUnmatched(unmatched, u, lay);
  }
  return { found, unmatched };
}

export async function parseDocx(buf: Buffer, lay: PackLayout): Promise<ParseResult> {
  return matchDocx(await readDocx(buf), lay);
}
