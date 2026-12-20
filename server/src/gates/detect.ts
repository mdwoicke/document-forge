// Finds the trigger phrases of rules.ts in a piece of text and quotes the sentence or clause around each one. Pure.
import { createHash } from 'node:crypto';
import type { GateField, GateHit } from '../../../shared/gates.ts';
import { JOB_TITLES, type Phrase } from './rules.ts';

export const MAX_QUOTE = 200;
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const memo = new Map<Phrase, RegExp>();
/** The word before and after must not run on: letters, digits and underscore count as part of a word. */
function pattern(p: Phrase): RegExp {
  let re = memo.get(p);
  if (!re) {
    const body = p.text.split(' ').map(esc).join('[\\s_-]+');
    const tail = p.how === 'stem' ? '[\\p{L}]*' : p.how === 'word' ? '(?:s|es)?' : '';
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${body}${tail}(?![\\p{L}\\p{N}_])`, p.how === 'acronym' ? 'gu' : 'giu');
    memo.set(p, re);
  }
  return re;
}

const TITLE_AFTER = new RegExp(`^[\\s-]+(?:${JOB_TITLES.join('|')})s?\\b(?!\\s+times?\\b)`, 'i');
const TITLE_BEFORE = /\b(?:head|director|vice president|vp)\s+of\s+(?:the\s+)?$/i;
/**
 * Part of a job title or a team's name. A word ending in "ed" describes people and does not name them: "authorized staff"
 * is about access. "Vendor lead time" is about a date, not a vendor lead.
 */
const isTitle = (word: string, before: string, after: string) => TITLE_BEFORE.test(before) || (!/ed$/i.test(word) && TITLE_AFTER.test(after));

const TOLD = '(?:alerted|notified|informed|told|emailed|contacted|advised|warned|copied)';
/** "Compliance is alerted", "Compliance and the data steward are notified", "Compliance receives the report" */
const TEAM_SUBJECT = new RegExp(`^(?:(?:,|\\s+and|\\s+or)\\s+(?:the\\s+)?[\\p{L}-]+(?:\\s+[\\p{L}-]+)?){0,3}?\\s+(?:(?:is|are|was|were|gets?|(?:has|have) been|(?:will|must|shall|should|can|may) be)\\s+(?:\\p{L}+ly\\s+)?${TOLD}|receives?)(?![\\p{L}])`, 'iu');
/** "... notifies Compliance", "... sent to Compliance", when the sentence or the clause ends there. */
const TEAM_OBJECT = /\b(?:(?:alert|email|warn|tell|inform)(?:s|ed|ing)?|told|notif(?:y|ies|ied|ying)|(?:sends?|sent|reported|forwarded|escalated)\s+(?:[\p{L}-]+\s+){0,4}?to)\s+(?:the\s+)?$/iu;
const CLAUSE_END = /^(?:\s*(?:[.,;:!?)]|$)|\s+(?:and|or|when|if|about|by|within|that|with|so|before|after|in|on|at|as)\b)/i;
const isToldTeam = (before: string, after: string) => TEAM_SUBJECT.test(after) || (TEAM_OBJECT.test(before) && CLAUSE_END.test(after));

interface Found { at: number; length: number; phrase: string }
/** Every phrase in one sentence, left to right. Where two overlap, the longer one is kept. */
export function findPhrases(text: string, phrases: Phrase[]): Found[] {
  const all: Found[] = [];
  for (const p of phrases) {
    if (p.near && !p.near.some((n) => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(n)}`, 'iu').test(text))) continue;
    for (const m of text.matchAll(pattern(p))) {
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      if (isTitle(m[0], before, after) || (p.team && isToldTeam(before, after))) continue;
      all.push({ at: m.index, length: m[0].length, phrase: p.text });
    }
  }
  const kept: Found[] = [];
  for (const f of all.sort((x, y) => x.at - y.at || y.length - x.length)) {
    const last = kept[kept.length - 1];
    if (last && f.at < last.at + last.length) { if (f.length > last.length) kept[kept.length - 1] = f; continue; }
    kept.push(f);
  }
  return kept;
}

/** Sentences, lines and table cells. Each is an exact piece of the text. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'(])|\s*[\r\n]+\s*|\s+\|\s+/u).map((x) => x.trim()).filter(Boolean);
}

/** A piece of the sentence of at most 200 characters around [at, end), cut at a clause or a word, "…" where it was cut. */
function clip(sentence: string, at: number, end: number): { quote: string; from: number; to: number; lead: number } {
  if (sentence.length <= MAX_QUOTE) return { quote: sentence, from: 0, to: sentence.length, lead: 0 };
  const room = MAX_QUOTE - 2;
  let from = Math.max(0, at - Math.floor((room - (end - at)) / 2));
  let to = Math.min(sentence.length, from + room);
  from = Math.max(0, to - room);
  if (from > 0) {
    const before = sentence.slice(from, at);
    const clause = Math.max(before.lastIndexOf(', '), before.lastIndexOf('; '), before.lastIndexOf(': '));
    const word = before.indexOf(' ');
    if (clause >= 0) from += clause + 2; else if (word >= 0) from += word + 1;
  }
  to = Math.min(sentence.length, from + room);
  if (to < sentence.length) { const space = sentence.lastIndexOf(' ', to); if (space >= end) to = space; }
  const lead = from > 0 ? 1 : 0;
  return { quote: `${lead ? '…' : ''}${sentence.slice(from, to)}${to < sentence.length ? '…' : ''}`, from, to, lead };
}

export interface Piece { itemId: string; field: GateField; text: string }

/** Every hit in the pieces. The same quote twice (a requirement that repeats its source sentence) is kept once. */
export function detect(pieces: Piece[], phrases: Phrase[]): GateHit[] {
  const out: GateHit[] = [];
  const seen = new Set<string>();
  for (const p of pieces) {
    for (const sentence of sentences(p.text)) {
      let left = findPhrases(sentence, phrases);
      while (left.length) {
        const { quote, from, to, lead } = clip(sentence, left[0].at, left[0].at + left[0].length);
        const inside = left.filter((f) => f.at >= from && f.at + f.length <= to);
        // a phrase longer than the room cannot happen with these lists, but never loop on it
        if (!inside.length) break;
        left = left.filter((f) => !inside.includes(f));
        const key = normal(quote).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ itemId: p.itemId, field: p.field, quote, marks: inside.map((f) => ({ at: f.at - from + lead, length: f.length, phrase: f.phrase })) });
      }
    }
  }
  return out;
}

const normal = (x: string) => x.replace(/\s+/g, ' ').trim();
/** A hash of everything a row was read from. Spacing does not count; ids do not count, so it follows the words only. */
export function textHash(pieces: Piece[]): string {
  return createHash('sha256').update(JSON.stringify(pieces.map((p) => [p.field, normal(p.text)]))).digest('hex').slice(0, 32);
}
