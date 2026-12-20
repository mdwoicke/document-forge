// Segmentation: parsed blocks -> numbered sentences with their heading trail, plus the outline.
import { createHash } from 'node:crypto';
import type { OutlineNode, Sentence } from '../../../shared/types.ts';
import type { ParsedBlock, ParsedDoc } from './parse.ts';

export function normaliseForHash(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}
export function sentenceHash(text: string): string {
  return createHash('sha256').update(normaliseForHash(text)).digest('hex');
}

// Words that end in a period without ending the sentence.
const ABBREV_ALWAYS = new Set([
  'e.g', 'i.e', 'eg', 'ie', 'mr', 'mrs', 'ms', 'dr', 'prof', 'vs', 'approx', 'inc', 'ltd', 'corp', 'co', 'jr', 'sr', 'st',
  'u.s', 'u.s.a', 'u.k', 'a.m', 'p.m', 'fig', 'figs', 'cf', 'al', 'dept', 'est', 'min', 'max', 'mt', 'jan', 'feb', 'mar',
  'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'n.b', 'attn', 'resp', 'govt',
]);
// Words that only act as abbreviations before a number ("No. 5", "Sec. 2.1").
const ABBREV_BEFORE_NUMBER = new Set(['no', 'nos', 'sec', 'secs', 'para', 'paras', 'art', 'vol', 'ver', 'rev', 'ch', 'pp', 'p', 'ref', 'item', 'tab', 'appx', 'ex', 'v']);

/**
 * Split prose into sentences. A boundary is ., ! or ? (plus closing quotes or brackets) followed by
 * whitespace and an upper-case letter, digit, quote or bracket. It is not a boundary after known
 * abbreviations, after initials such as "U.S.", after a leading list or section number, or inside
 * decimals and file names (which have no space after the period anyway).
 */
export function splitSentences(text: string): string[] {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out: string[] = [];
  let start = 0;
  const re = /([.!?])(["'”’)\]]*)\s+(?=["'“‘(\[]?[A-Z0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const endOfPunct = m.index + 1 + m[2].length;
    const current = s.slice(start, m.index + 1);
    if (m[1] === '.' && !isBoundaryAfterPeriod(current, s.slice(re.lastIndex))) continue;
    const piece = s.slice(start, endOfPunct).trim();
    if (piece) out.push(piece);
    start = re.lastIndex;
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function isBoundaryAfterPeriod(sentenceSoFar: string, rest: string): boolean {
  // the token that the period ends, e.g. "e.g." -> "e.g", "U.S." -> "U.S"
  const tokMatch = /(\S+)\.$/.exec(sentenceSoFar);
  if (!tokMatch) return true;
  const token = tokMatch[1].replace(/^["'“‘(\[]+/, '');
  const lower = token.toLowerCase();
  if (ABBREV_ALWAYS.has(lower)) return false;
  if (ABBREV_BEFORE_NUMBER.has(lower) && /^\d/.test(rest)) return false;
  if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(token)) return false;          // U.S, e.g, a.m
  if (/^[A-Z]$/.test(token)) return false;                             // a middle initial "J."
  // a leading list or section number: "1. The file ..." or "2.1. Scope"
  if (/^\d{1,3}(\.\d{1,3})*$/.test(token) && sentenceSoFar.trim() === `${token}.`) return false;
  return true;
}

/** Where each diagram shape sentence sits: its own shape id and the id of the container (swimlane) holding it. Structure only, no text. */
export interface ShapePlace { idx: number; id?: string; parent?: string }
/** Transcripts: who spoke each sentence (the label as read, replaced at intake) and when. */
export interface TurnPlace { idx: number; speaker?: string; at?: string }
export interface SegmentResult { sentences: Sentence[]; outline: OutlineNode[]; shapes?: ShapePlace[]; turns?: TurnPlace[] }

export function renderRow(headers: string[], cells: string[]): string {
  const parts: string[] = [];
  cells.forEach((c, i) => {
    const v = (c ?? '').trim();
    if (!v) return;
    const h = (headers[i] ?? '').trim() || `Column ${i + 1}`;
    parts.push(`${h}: ${v}`);
  });
  return parts.join('; ');
}

export function segment(parsed: ParsedDoc, ids: { docId: string; docVersionId: string }): SegmentResult {
  const sentences: Sentence[] = [];
  const outline: OutlineNode[] = [];
  const shapes: ShapePlace[] = [];
  const turns: TurnPlace[] = [];
  const trail: { level: number; text: string; node: OutlineNode }[] = [];
  const push = (kind: Sentence['kind'], text: string, table?: Sentence['table']) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return;
    const idx = sentences.length;
    sentences.push({
      id: `${ids.docVersionId}:${idx}`, docId: ids.docId, docVersionId: ids.docVersionId, idx,
      sectionPath: trail.map((x) => x.text), kind, text: t, hash: sentenceHash(t), table,
    });
  };

  const close = (level: number) => {
    while (trail.length && trail[trail.length - 1].level >= level) trail.pop();
  };

  for (const b of parsed.blocks as ParsedBlock[]) {
    switch (b.type) {
      case 'heading': {
        close(b.level);
        const node: OutlineNode = { id: `H-${outline.length + 1}`, level: b.level, number: b.number, title: b.text, firstSentence: sentences.length, lastSentence: sentences.length };
        outline.push(node);
        trail.push({ level: b.level, text: b.text, node });
        push('heading', b.text);
        break;
      }
      case 'paragraph': {
        const before = sentences.length;
        for (const s of splitSentences(b.text)) push('prose', s);
        if (b.speaker !== undefined || b.at !== undefined) for (let i = before; i < sentences.length; i++) turns.push({ idx: i, speaker: b.speaker, at: b.at });
        break;
      }
      case 'list-item':
        push('list-item', b.text);
        break;
      case 'table':
        b.rows.forEach((cells, i) => {
          const text = renderRow(b.headers, cells);
          if (text) push('table-row', text, { row: i + 1, headers: [...b.headers], cells: [...cells] });
        });
        break;
      case 'shape': {
        const before = sentences.length;
        push('shape', b.connectsTo?.length ? `${b.text} (next: ${b.connectsTo.join('; ')})` : b.text);
        if (sentences.length > before) shapes.push({ idx: before, id: b.id, parent: b.parent });
        break;
      }
    }
  }

  // each outline node runs until the next heading at the same or a higher level
  for (let i = 0; i < outline.length; i++) {
    const n = outline[i];
    let end = sentences.length - 1;
    for (let j = i + 1; j < outline.length; j++) {
      if (outline[j].level <= n.level) { end = outline[j].firstSentence - 1; break; }
    }
    n.lastSentence = Math.max(n.firstSentence, end);
  }
  const out: SegmentResult = shapes.length ? { sentences, outline, shapes } : { sentences, outline };
  if (turns.length) out.turns = turns;
  return out;
}
