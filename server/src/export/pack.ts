// Share packs (shared/share.ts) in the exporters: helpers shared by the Word, PDF and Excel drawing of a pack's
// opening page, its reply tables and its running header and footer. A model without `.pack` and a table without
// `.reply` never reach this code, so the generated documents keep their own look.
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import type { PackHeader, ReplyTableHint } from '../../../shared/share.ts';
import type { TableBlock } from './common.ts';
import type { Measure } from './layout.ts';

/** The pack palette: the app's navy as the one accent, greys for everything else (prints cleanly in black and white). */
export const PACK = {
  navy: '1F3A5F',
  ink: '111827',
  text: '1F2937',
  muted: '4B5563',
  soft: '6B7280',
  rule: 'CBD5E1',
  hair: 'E2E8F0',
  boxFill: 'F6F8FB',
  boxLine: 'A9B4C2',
  panel: 'F3F6FA',
} as const;

export type ReplyTable = TableBlock & { reply: ReplyTableHint };

export function isPack(model: DocModel): model is DocModel & { pack: PackHeader } {
  return !!model.pack;
}

export function isReplyTable(b: DocBlock | undefined): b is ReplyTable {
  return !!b && b.t === 'table' && !!b.reply;
}

export type ColumnRole = 'ref' | 'answer' | 'choice' | 'flag' | 'text';

const YES_NO = /^(yes|no|y|n|)$/i;

/** A yes/no column such as "Blocking": drawn as a tag on the rows that say yes, and sized to the tag. */
export function isFlagColumn(b: TableBlock, i: number): boolean {
  return b.rows.length > 0 && b.rows.every((r) => YES_NO.test(String(r.cells[i] ?? '').trim())) && b.rows.some((r) => /^y/i.test(String(r.cells[i] ?? '').trim()));
}

/** The tag a flag cell shows ("BLOCKING" for a yes under "Blocking"), or ''. */
export function flagText(column: string, cell: unknown): string {
  return /^y/i.test(String(cell ?? '').trim()) ? column.trim().toUpperCase() : '';
}

/**
 * What each column of a reply table is for. The choice column takes tick boxes whether or not it is also listed in
 * `answerColumns`; a choice column without choices is an ordinary answer column.
 */
export function replyRoles(b: ReplyTable): ColumnRole[] {
  const r = b.reply;
  return b.columns.map((_, i) => {
    if (i === r.refColumn) return 'ref';
    if (i === r.choiceColumn && r.choices?.length) return 'choice';
    if (r.answerColumns.includes(i) || i === r.choiceColumn) return 'answer';
    return isFlagColumn(b, i) ? 'flag' : 'text';
  });
}

/** The column that carries an item's tag (BLOCKING) above its text: the first ordinary text column. */
export function tagColumn(roles: ColumnRole[]): number {
  return roles.indexOf('text');
}

/** A row's tag as printed ("BLOCKING"), or ''. */
export function rowTag(row: { tag?: string }): string {
  return (row.tag ?? '').trim().toUpperCase();
}

/** A writable cell: empty on the page whatever the model holds. */
export function writable(role: ColumnRole): boolean {
  return role === 'answer' || role === 'choice';
}

// ---- dates -------------------------------------------------------------------------------------------------------

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parts(iso: string | undefined): { y: number; m: number; d: number; dow: number } | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((iso ?? '').trim());
  if (!m) return undefined;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  // the calendar date as written, in UTC: no time zone may move it to the day before
  return { y, m: mo, d, dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() };
}

/** "Friday, 8 January 2027" (the day before the month, so it reads the same in the US and the UK). */
export function longDate(iso: string | undefined): string {
  const p = parts(iso);
  return p ? `${DAYS[p.dow]}, ${p.d} ${MONTHS[p.m - 1]} ${p.y}` : (iso ?? '').trim();
}

/** "8 January 2027". */
export function plainDate(iso: string | undefined): string {
  const p = parts(iso);
  return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : (iso ?? '').trim();
}

/** "Fri 8 Jan 2027". */
export function shortDate(iso: string | undefined): string {
  const p = parts(iso);
  return p ? `${DAYS[p.dow].slice(0, 3)} ${p.d} ${MONTHS[p.m - 1].slice(0, 3)} ${p.y}` : (iso ?? '').trim();
}

// ---- running header and footer -----------------------------------------------------------------------------------

/** "VEEF-PK-007  ·  Open questions for the Enrollment Operations Manager" */
export function runningTitle(h: PackHeader): string {
  return `${h.ref}  ·  ${h.title}`;
}

/** "Reply by Fri 8 Jan 2027", or '' when no date was set. */
export function runningReplyBy(h: PackHeader): string {
  return h.replyBy ? `Reply by ${shortDate(h.replyBy)}` : '';
}

/** "Prepared for Enrollment Operations Manager" */
export function preparedFor(h: PackHeader): string {
  return `Prepared for ${h.preparedFor}`;
}

/** The line at the foot of the opening page. */
export function quoteLine(h: PackHeader): string {
  return `Please quote ${h.ref} in the subject of your reply.`;
}

// ---- reply table widths -----------------------------------------------------------------------------------------

/** Does a reply table go on landscape pages: when it asks for it (`wide`) or has more reading columns than a portrait page holds. */
export function replyLandscape(b: ReplyTable): boolean {
  const roles = replyRoles(b);
  return !!b.wide || roles.filter((r) => r === 'text' || r === 'answer').length >= 4;
}

/** The text of a ref drawn on one line, or broken only after a slash ("REQ-011/" "REQ-106"), never inside an id. */
export function refPieces(ref: string): string[] {
  return ref.split(/(?<=\/)/).filter(Boolean);
}

/**
 * Column widths of a reply table, in the unit of `total`. The short columns (the ref, a yes/no flag, the tick boxes)
 * are sized to what they hold; content-based sizing would shrink an empty answer column to the width of its header,
 * so the answer columns get a fixed share of the rest and the reading columns share what is left by how much they
 * hold. A ref is never broken inside an id.
 */
export function replyWidths(b: ReplyTable, total: number, measure: Measure, size: number, pad: number): number[] {
  const roles = replyRoles(b);
  const n = roles.length;
  const widths = new Array<number>(n).fill(0);
  const headSize = size * 0.75;
  const headerWord = (i: number) => Math.max(0, ...b.columns[i].toUpperCase().split(/\s+/).map((w) => measure(w, headSize, true) + w.length * 0.6));
  const longestWord = (i: number) => Math.max(headerWord(i), ...b.rows.flatMap((r) => String(r.cells[i] ?? '').split(/\s+/)).filter(Boolean).map((w) => measure(w, size, false)));
  let fixed = 0;
  roles.forEach((role, i) => {
    if (role === 'ref') {
      const whole = Math.max(...b.rows.map((r) => measure(String(r.cells[i] ?? ''), size + 0.5, true)), 0);
      const piece = Math.max(...b.rows.flatMap((r) => refPieces(String(r.cells[i] ?? ''))).map((p) => measure(p, size + 0.5, true)), 0);
      const w = whole + pad * 2 + 2 <= total * 0.16 ? whole : piece;
      widths[i] = Math.max(w + pad * 2 + 2, headerWord(i) + pad * 2, total * 0.06);
    } else if (role === 'choice') {
      const label = Math.max(...(b.reply.choices ?? []).map((c) => measure(c, size, false)));
      widths[i] = Math.max(label + size * 1.9 + pad * 2, headerWord(i) + pad * 2, total * 0.09);
    } else if (role === 'flag') {
      const tag = measure(b.columns[i].toUpperCase(), size * 0.7, true) + b.columns[i].length * 0.9 + 12;
      widths[i] = Math.max(tag, headerWord(i)) + pad * 2 + 2;
    }
    fixed += widths[i];
  });
  const answers = roles.map((r, i) => (r === 'answer' ? i : -1)).filter((i) => i >= 0);
  const texts = roles.map((r, i) => (r === 'text' ? i : -1)).filter((i) => i >= 0);
  const flexible = Math.max(0, total - fixed);
  const share = !texts.length ? 1 : answers.length === 1 ? (texts.length >= 3 ? 0.3 : 0.38) : Math.min(0.5, 0.24 * answers.length);
  const answerTotal = answers.length ? flexible * share : 0;
  for (const i of answers) widths[i] = answerTotal / answers.length;
  if (texts.length) {
    const left = flexible - answerTotal;
    const weight = texts.map((i) => Math.sqrt(Math.max(1, b.rows.reduce((a, r) => a + String(r.cells[i] ?? '').length, 0))));
    const minW = texts.map((i) => Math.max(total * 0.12, longestWord(i) + pad * 2 + 1));
    const sum = weight.reduce((a, x) => a + x, 0);
    let ws = weight.map((w) => (left * w) / sum);
    // no reading column narrower than its longest word or an eighth of the table; the others give way
    for (let pass = 0; pass < 3; pass++) {
      const short = ws.map((w, k) => Math.max(0, minW[k] - w)).reduce((a, x) => a + x, 0);
      if (short <= 0.01) break;
      const room = ws.map((w, k) => (w > minW[k] ? w - minW[k] : 0));
      const roomSum = room.reduce((a, x) => a + x, 0) || 1;
      ws = ws.map((w, k) => (w < minW[k] ? minW[k] : w - (short * room[k]) / roomSum));
    }
    texts.forEach((i, k) => { widths[i] = ws[k]; });
  } else if (!answers.length) {
    for (let i = 0; i < n; i++) widths[i] += flexible / n;
  }
  // the widths add up to the table width exactly
  const sum = widths.reduce((a, x) => a + x, 0);
  return widths.map((w) => (w * total) / sum);
}

/** The least height of an item's answer box, in points: room for a few lines of a real answer. */
export function answerMinHeight(b: ReplyTable, kind: PackHeader['kind'] | undefined): number {
  const roles = replyRoles(b);
  const choices = roles.includes('choice') ? (b.reply.choices?.length ?? 0) : 0;
  // a combined pack holds several tables: a table with no choice column is its questions table
  const k = kind === 'combined' ? (choices ? 'decisions' : 'questions') : kind;
  const base = k === 'questions' || k === 'partner' ? 82 : k === 'wording' ? 74 : 62;
  return Math.max(base, choices * 17 + 18);
}
