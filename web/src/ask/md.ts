// The small Markdown subset an answer may use, parsed to plain data: paragraphs, "### " headings, "- " and "1. " lists,
// **bold**, *italic*, `code`. There is no HTML and there are no links: anything else stays as the characters that were
// written, and Md.tsx turns this data into React elements, so nothing in an answer can become markup.
import { splitIds } from './ids.ts';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'id'; v: string }
  | { t: 'b' | 'i'; c: Inline[] };
export type MdBlock =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; c: Inline[] }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'ol'; start: number; items: Inline[][] };

const MARK = /`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/s;

export function parseInline(src: string, ids: Iterable<string> = []): Inline[] {
  const known = [...ids];
  const out: Inline[] = [];
  const words = (s: string) => { for (const p of splitIds(s, known)) out.push('id' in p ? { t: 'id', v: p.id } : { t: 'text', v: p.text }); };
  let rest = src;
  for (let m = MARK.exec(rest); m; m = MARK.exec(rest)) {
    words(rest.slice(0, m.index));
    if (m[1] !== undefined) {
      const parts = splitIds(m[1], known);
      out.push(parts.length === 1 && 'id' in parts[0] ? { t: 'id', v: parts[0].id } : { t: 'code', v: m[1] });
    } else if (m[2] !== undefined) out.push({ t: 'b', c: parseInline(m[2], known) });
    else out.push({ t: 'i', c: parseInline(m[3], known) });
    rest = rest.slice(m.index + m[0].length);
  }
  words(rest);
  return out;
}

const HEAD = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/;
const BULLET = /^\s*[-*]\s+(.+)$/;
const NUMBER = /^\s*(\d{1,4})[.)]\s+(.+)$/;

export function parseMd(src: string, ids: Iterable<string> = []): MdBlock[] {
  const known = [...ids];
  const out: MdBlock[] = [];
  let para: string[] = [];
  let list: { t: 'ul' | 'ol'; start: number; items: string[] } | undefined;
  let gap = false; // a blank line was passed inside the open list
  const endPara = () => { if (para.length) out.push({ t: 'p', c: parseInline(para.join(' '), known) }); para = []; };
  const endList = () => {
    if (list) { const items = list.items.map((s) => parseInline(s, known)); out.push(list.t === 'ul' ? { t: 'ul', items } : { t: 'ol', start: list.start, items }); }
    list = undefined; gap = false;
  };
  const item = (t: 'ul' | 'ol', text: string, start = 1) => {
    endPara();
    if (list && list.t !== t) endList();
    list ??= { t, start, items: [] };
    list.items.push(text); gap = false;
  };
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) { endPara(); if (list) gap = true; continue; }
    const h = HEAD.exec(line); const b = BULLET.exec(line); const n = NUMBER.exec(line);
    if (h) { endPara(); endList(); out.push({ t: 'h', c: parseInline(h[1], known) }); }
    else if (b) item('ul', b[1]);
    else if (n) item('ol', n[2], Number(n[1]));
    else if (list && !gap) list.items[list.items.length - 1] += ` ${line.trim()}`;
    else { endList(); para.push(line.trim()); }
  }
  endPara(); endList();
  return out;
}

/** The words with the marks taken off, for the clipboard and for screen readers. */
export function plainMd(src: string): string {
  const flat = (c: Inline[]): string => c.map((x) => ('c' in x ? flat(x.c) : x.v)).join('');
  return parseMd(src).map((b) => (b.t === 'ul' ? b.items.map((i) => `- ${flat(i)}`).join('\n')
    : b.t === 'ol' ? b.items.map((i, k) => `${b.start + k}. ${flat(i)}`).join('\n') : flat(b.c))).join('\n\n');
}
